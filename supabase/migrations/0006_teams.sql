-- =====================================================================
-- Mailsort :: 0006 teams
--
-- Personal users stay an org of one; nothing here changes for them. This adds
-- the pieces a team needs: invitations, and a guard so an org can never lose
-- its last owner.
-- =====================================================================

create type invitation_status as enum ('pending', 'accepted', 'revoked', 'expired');

create table public.invitations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs(id) on delete cascade,
  email        citext not null,
  role         org_role not null default 'member',
  status       invitation_status not null default 'pending',
  -- Random, single use, and never the id: the id is guessable from a URL.
  token        text not null unique,
  invited_by   uuid references public.users(id) on delete set null,
  accepted_by  uuid references public.users(id) on delete set null,
  expires_at   timestamptz not null default now() + interval '14 days',
  accepted_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger invitations_touch before update on public.invitations
  for each row execute function public.touch_updated_at();

create index invitations_org_idx on public.invitations (org_id, status);
create index invitations_email_idx on public.invitations (email, status);
-- One live invitation per address per org; re-inviting updates rather than
-- piling up duplicates the user would have to reason about.
create unique index invitations_pending_idx
  on public.invitations (org_id, email)
  where status = 'pending';

alter table public.invitations enable row level security;

create policy invitations_select on public.invitations for select to authenticated
  using (public.auth_is_org_admin(org_id));

create policy invitations_write on public.invitations for all to authenticated
  using (public.auth_is_org_admin(org_id))
  with check (public.auth_is_org_admin(org_id));

-- ---------------------------------------------------------------------
-- An org with no owner cannot be administered by anyone, and RLS would lock
-- everyone out of their own data. Refuse the change rather than repair it.
-- ---------------------------------------------------------------------
create or replace function public.protect_last_owner()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_org uuid := coalesce(old.org_id, new.org_id);
  v_owners int;
begin
  -- Only relevant when an owner is being demoted or removed.
  if tg_op = 'UPDATE' and old.role = 'owner' and new.role = 'owner' then
    return new;
  end if;
  if old.role is distinct from 'owner' then
    return coalesce(new, old);
  end if;

  select count(*) into v_owners
  from public.memberships m
  where m.org_id = v_org and m.role = 'owner' and m.id <> old.id;

  if v_owners = 0 then
    raise exception 'An organisation must keep at least one owner'
      using errcode = 'check_violation';
  end if;

  return coalesce(new, old);
end $$;

drop trigger if exists memberships_protect_last_owner on public.memberships;
create trigger memberships_protect_last_owner
  before update or delete on public.memberships
  for each row execute function public.protect_last_owner();

-- ---------------------------------------------------------------------
-- Accepting an invitation needs to write a membership for a user who is not
-- yet a member, which RLS correctly forbids. This is the one sanctioned way in.
-- ---------------------------------------------------------------------
create or replace function public.accept_invitation(p_token text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_invite public.invitations%rowtype;
  v_user   uuid := auth.uid();
  v_email  citext;
begin
  if v_user is null then
    raise exception 'You must be signed in to accept an invitation';
  end if;

  select * into v_invite from public.invitations
  where token = p_token and status = 'pending'
  for update;

  if not found then
    raise exception 'That invitation is no longer valid';
  end if;

  if v_invite.expires_at < now() then
    update public.invitations set status = 'expired' where id = v_invite.id;
    raise exception 'That invitation has expired';
  end if;

  select email into v_email from public.users where id = v_user;
  -- An invitation is addressed to a person, not transferable to whoever
  -- happens to hold the link.
  if v_email is distinct from v_invite.email then
    raise exception 'That invitation was sent to a different address';
  end if;

  insert into public.memberships (org_id, user_id, role)
  values (v_invite.org_id, v_user, v_invite.role)
  on conflict (org_id, user_id) do update set role = excluded.role;

  update public.invitations
  set status = 'accepted', accepted_by = v_user, accepted_at = now()
  where id = v_invite.id;

  return v_invite.org_id;
end $$;

revoke all on function public.accept_invitation(text) from public, anon;
grant execute on function public.accept_invitation(text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Creating a team org, with the creator as its owner.
-- ---------------------------------------------------------------------
create or replace function public.create_team_org(p_name text, p_kind org_kind default 'business')
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid;
begin
  if v_user is null then
    raise exception 'You must be signed in';
  end if;

  insert into public.orgs (name, slug, kind, is_personal)
  values (p_name, public.generate_org_slug(p_name), p_kind, false)
  returning id into v_org;

  insert into public.memberships (org_id, user_id, role)
  values (v_org, v_user, 'owner');

  insert into public.billing (org_id, plan) values (v_org, 'free');

  return v_org;
end $$;

revoke all on function public.create_team_org(text, org_kind) from public, anon;
grant execute on function public.create_team_org(text, org_kind) to authenticated, service_role;
