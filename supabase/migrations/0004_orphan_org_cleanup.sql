-- =====================================================================
-- Mailsort :: 0004 do not leave personal orgs behind
--
-- Deleting an auth user cascades to public.users and its memberships, but the
-- personal org created by the signup trigger has no owning foreign key, so it
-- survived as an orphan — along with its mailboxes and their Vault secrets.
-- "Disconnect and delete all my data" has to mean it.
-- =====================================================================

create or replace function public.cleanup_orphan_personal_org()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  -- Only when the last member is gone, and only for orgs of one. A team org
  -- outlives its members and must be deleted deliberately.
  if not exists (
    select 1 from public.memberships m where m.org_id = old.org_id
  ) and exists (
    select 1 from public.orgs o where o.id = old.org_id and o.is_personal
  ) then
    -- purge_org clears Vault secrets first, then cascades the rest.
    perform public.purge_org(old.org_id);
  end if;
  return old;
end $$;

drop trigger if exists memberships_cleanup_orphan_org on public.memberships;
create trigger memberships_cleanup_orphan_org
  after delete on public.memberships
  for each row execute function public.cleanup_orphan_personal_org();
