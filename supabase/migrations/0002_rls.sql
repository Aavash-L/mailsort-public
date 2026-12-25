-- =====================================================================
-- Mailsort :: 0002 row level security
-- Rule of the house: nothing is readable unless it belongs to an org the
-- caller is a member of. Token material is not readable by anyone but the
-- service role.
-- =====================================================================

-- ---------------------------------------------------------------------
-- helpers. SECURITY DEFINER so membership lookups don't recurse through
-- the very policies that call them.
-- ---------------------------------------------------------------------
create or replace function public.auth_org_ids()
returns setof uuid
language sql stable security definer set search_path = public, pg_temp
as $$
  select m.org_id from public.memberships m where m.user_id = auth.uid()
$$;

create or replace function public.auth_role_in(p_org uuid)
returns org_role
language sql stable security definer set search_path = public, pg_temp
as $$
  select m.role from public.memberships m
  where m.user_id = auth.uid() and m.org_id = p_org
$$;

create or replace function public.auth_is_org_admin(p_org uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.org_id = p_org
      and m.role in ('owner','admin')
  )
$$;

-- A mailbox is visible to its connector, to org admins, and — when it is a
-- shared mailbox — to every member of the org.
create or replace function public.auth_can_access_mailbox(p_mailbox uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.mailboxes mb
    join public.memberships m
      on m.org_id = mb.org_id and m.user_id = auth.uid()
    where mb.id = p_mailbox
      and (
        mb.user_id = auth.uid()
        or mb.kind = 'shared'
        or m.role in ('owner','admin')
      )
  )
$$;

revoke execute on function public.auth_org_ids()            from public;
revoke execute on function public.auth_role_in(uuid)        from public;
revoke execute on function public.auth_is_org_admin(uuid)   from public;
revoke execute on function public.auth_can_access_mailbox(uuid) from public;
grant  execute on function public.auth_org_ids()            to authenticated, service_role;
grant  execute on function public.auth_role_in(uuid)        to authenticated, service_role;
grant  execute on function public.auth_is_org_admin(uuid)   to authenticated, service_role;
grant  execute on function public.auth_can_access_mailbox(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- enable RLS everywhere. A table with RLS on and no policy denies all,
-- which is exactly what we want for oauth_tokens.
-- ---------------------------------------------------------------------
alter table public.orgs                   enable row level security;
alter table public.users                  enable row level security;
alter table public.memberships            enable row level security;
alter table public.mailboxes              enable row level security;
alter table public.oauth_tokens           enable row level security;
alter table public.folders                enable row level security;
alter table public.rules                  enable row level security;
alter table public.sender_cache           enable row level security;
alter table public.email_decisions        enable row level security;
alter table public.corrections            enable row level security;
alter table public.backfill_jobs          enable row level security;
alter table public.provider_subscriptions enable row level security;
alter table public.billing                enable row level security;
alter table public.audit_log              enable row level security;

-- Deliberately NOT using FORCE ROW LEVEL SECURITY. Force makes policies apply
-- to the table owner too, which would silently starve our own SECURITY DEFINER
-- functions (purge_mailbox_secrets, the signup trigger) of the rows they need.
-- anon and authenticated are already fully denied on the sensitive tables by
-- the REVOKEs below plus the absence of any policy.

-- ---------------------------------------------------------------------
-- orgs
-- ---------------------------------------------------------------------
create policy orgs_select on public.orgs for select to authenticated
  using (id in (select public.auth_org_ids()));

create policy orgs_update on public.orgs for update to authenticated
  using (public.auth_is_org_admin(id))
  with check (public.auth_is_org_admin(id));

-- ---------------------------------------------------------------------
-- users :: yourself, plus anyone you share an org with
-- ---------------------------------------------------------------------
create policy users_select_self on public.users for select to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1 from public.memberships m
      where m.user_id = public.users.id
        and m.org_id in (select public.auth_org_ids())
    )
  );

create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- ---------------------------------------------------------------------
-- memberships
-- ---------------------------------------------------------------------
create policy memberships_select on public.memberships for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy memberships_write on public.memberships for all to authenticated
  using (public.auth_is_org_admin(org_id))
  with check (public.auth_is_org_admin(org_id));

-- ---------------------------------------------------------------------
-- mailboxes
-- ---------------------------------------------------------------------
create policy mailboxes_select on public.mailboxes for select to authenticated
  using (public.auth_can_access_mailbox(id));

-- settings (thresholds, pause, auto-create) are editable by the connector
-- or an org admin. Rows are created server side during the OAuth callback.
create policy mailboxes_update on public.mailboxes for update to authenticated
  using (user_id = auth.uid() or public.auth_is_org_admin(org_id))
  with check (user_id = auth.uid() or public.auth_is_org_admin(org_id));

create policy mailboxes_delete on public.mailboxes for delete to authenticated
  using (user_id = auth.uid() or public.auth_is_org_admin(org_id));

-- ---------------------------------------------------------------------
-- oauth_tokens :: deliberately no policies. service_role only.
-- ---------------------------------------------------------------------
revoke all on public.oauth_tokens from anon, authenticated;

-- ---------------------------------------------------------------------
-- folders
-- ---------------------------------------------------------------------
create policy folders_select on public.folders for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

create policy folders_update on public.folders for update to authenticated
  using (public.auth_can_access_mailbox(mailbox_id))
  with check (public.auth_can_access_mailbox(mailbox_id));

-- ---------------------------------------------------------------------
-- rules :: org rules are shared, personal rules are private to their author
-- ---------------------------------------------------------------------
create policy rules_select on public.rules for select to authenticated
  using (
    org_id in (select public.auth_org_ids())
    and (scope <> 'personal' or created_by = auth.uid())
    and (mailbox_id is null or public.auth_can_access_mailbox(mailbox_id))
  );

create policy rules_insert on public.rules for insert to authenticated
  with check (
    org_id in (select public.auth_org_ids())
    and (mailbox_id is null or public.auth_can_access_mailbox(mailbox_id))
    and (scope <> 'org' or public.auth_is_org_admin(org_id))
    and created_by = auth.uid()
  );

create policy rules_update on public.rules for update to authenticated
  using (
    org_id in (select public.auth_org_ids())
    and (scope = 'org' and public.auth_is_org_admin(org_id) or created_by = auth.uid())
  )
  with check (org_id in (select public.auth_org_ids()));

create policy rules_delete on public.rules for delete to authenticated
  using (
    org_id in (select public.auth_org_ids())
    and (scope = 'org' and public.auth_is_org_admin(org_id) or created_by = auth.uid())
  );

-- ---------------------------------------------------------------------
-- sender_cache :: readable, and clearable when the user wants a fresh take
-- ---------------------------------------------------------------------
create policy sender_cache_select on public.sender_cache for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

create policy sender_cache_delete on public.sender_cache for delete to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

-- ---------------------------------------------------------------------
-- email_decisions :: read only from the client. Every mutation (apply,
-- undo, review resolution) goes through a server route so it can also talk
-- to the provider and write the audit log.
-- ---------------------------------------------------------------------
create policy email_decisions_select on public.email_decisions for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

-- ---------------------------------------------------------------------
-- corrections
-- ---------------------------------------------------------------------
create policy corrections_select on public.corrections for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

create policy corrections_insert on public.corrections for insert to authenticated
  with check (public.auth_can_access_mailbox(mailbox_id));

create policy corrections_update on public.corrections for update to authenticated
  using (public.auth_can_access_mailbox(mailbox_id))
  with check (public.auth_can_access_mailbox(mailbox_id));

-- ---------------------------------------------------------------------
-- backfill_jobs / provider_subscriptions
-- ---------------------------------------------------------------------
create policy backfill_jobs_select on public.backfill_jobs for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

-- provider_subscriptions: infrastructure state, service_role only
revoke all on public.provider_subscriptions from anon, authenticated;

-- ---------------------------------------------------------------------
-- billing :: readable by members, written by the Stripe webhook
-- ---------------------------------------------------------------------
create policy billing_select on public.billing for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------
-- audit_log :: admins read, nobody writes from the client
-- ---------------------------------------------------------------------
create policy audit_log_select on public.audit_log for select to authenticated
  using (public.auth_is_org_admin(org_id));
