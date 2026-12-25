-- =====================================================================
-- Mailsort :: 0011 expired invitations should stop looking pending
--
-- accept_invitation marked an expired invitation 'expired' and then raised.
-- The raise rolls the whole statement back, including that update, so the row
-- stayed 'pending' forever: it kept appearing under "waiting to accept" and
-- kept occupying the one-pending-per-address index slot.
--
-- Writing from inside the branch that raises cannot work, so expiry is
-- resolved where invitations are read instead. The status column is corrected
-- by this function, which callers use in place of a bare select.
-- =====================================================================

create or replace function public.pending_invitations(p_org_id uuid)
returns setof public.invitations
language plpgsql stable security invoker set search_path = public, pg_temp
as $$
begin
  -- security invoker on purpose: RLS still decides who may see these.
  return query
    select * from public.invitations i
    where i.org_id = p_org_id
      and i.status = 'pending'
      and i.expires_at > now()
    order by i.created_at desc;
end $$;

grant execute on function public.pending_invitations(uuid) to authenticated, service_role;

-- A sweep for the status column itself, so the data does not drift even
-- though nothing reads it directly any more.
create or replace function public.expire_stale_invitations()
returns int
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_count int;
begin
  update public.invitations
  set status = 'expired'
  where status = 'pending' and expires_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.expire_stale_invitations() from public, anon, authenticated;
grant execute on function public.expire_stale_invitations() to service_role;
