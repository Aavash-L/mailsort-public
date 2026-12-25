-- =====================================================================
-- Mailsort :: 0007 let a purge delete an org that still has an owner
--
-- The last-owner trigger from 0006 also fires when memberships are cascade
-- deleted by dropping the org itself, which made purge_org raise and left
-- "delete all my data" broken. The guard is about demoting someone inside a
-- live org, not about tearing one down.
--
-- A transaction-local flag rather than inferring intent from whether the org
-- row is still visible: cascade ordering is an implementation detail, and
-- data deletion is not something to leave resting on one.
-- =====================================================================

create or replace function public.protect_last_owner()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_org uuid := coalesce(old.org_id, new.org_id);
  v_owners int;
begin
  -- Set by purge_org for the life of its transaction.
  if coalesce(current_setting('mailsort.purging', true), '') = 'on' then
    return coalesce(new, old);
  end if;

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

create or replace function public.purge_org(p_org_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare mb record;
begin
  -- true = transaction-local, so it cannot leak into another statement.
  perform set_config('mailsort.purging', 'on', true);

  for mb in select id from public.mailboxes where org_id = p_org_id loop
    perform public.purge_mailbox_secrets(mb.id);
  end loop;

  -- everything else cascades from orgs
  delete from public.orgs where id = p_org_id;

  perform set_config('mailsort.purging', 'off', true);
end $$;

revoke all on function public.purge_org(uuid) from public, anon, authenticated;
grant execute on function public.purge_org(uuid) to service_role;
