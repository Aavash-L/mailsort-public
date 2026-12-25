-- A password account with no way back in is a lockout, not a feature. Reset
-- reuses the six-digit machinery, which means one table now serves two
-- purposes and a signup code must never be spendable as a reset code.
alter table public.email_verifications
  add column if not exists purpose text not null default 'signup';

alter table public.email_verifications
  drop constraint if exists email_verifications_pkey;

alter table public.email_verifications
  add primary key (user_id, purpose);

alter table public.email_verifications
  drop constraint if exists email_verifications_purpose_check;
alter table public.email_verifications
  add constraint email_verifications_purpose_check
  check (purpose in ('signup', 'reset'));

/**
 * Same checks as before, now scoped to what the code was issued for.
 * Verifying a signup stamps verified_at; a reset must not, or a code sent to
 * an unverified address would quietly promote it.
 */
create or replace function public.verify_email_code(
  p_user_id uuid,
  p_hash    text,
  p_max     int default 5,
  p_purpose text default 'signup'
)
returns table (ok boolean, reason text)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row public.email_verifications;
begin
  select * into v_row from public.email_verifications
   where user_id = p_user_id and purpose = p_purpose for update;

  if not found then
    return query select false, 'no_code'; return;
  end if;
  if v_row.expires_at < now() then
    delete from public.email_verifications
     where user_id = p_user_id and purpose = p_purpose;
    return query select false, 'expired'; return;
  end if;
  if v_row.attempts >= p_max then
    return query select false, 'too_many'; return;
  end if;

  update public.email_verifications
     set attempts = attempts + 1
   where user_id = p_user_id and purpose = p_purpose;

  if v_row.code_hash <> p_hash then
    return query select false, 'wrong'; return;
  end if;

  delete from public.email_verifications
   where user_id = p_user_id and purpose = p_purpose;

  if p_purpose = 'signup' then
    update public.users set verified_at = now() where id = p_user_id;
  end if;

  return query select true, 'ok';
end;
$$;

revoke execute on function public.verify_email_code(uuid, text, int, text)
  from public, anon, authenticated;
grant execute on function public.verify_email_code(uuid, text, int, text) to service_role;
