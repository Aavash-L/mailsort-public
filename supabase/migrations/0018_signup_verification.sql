-- Bots must not spend Google's hundred.
--
-- Every unverified signup that reaches an OAuth screen is a slot we cannot
-- get back, so the address has to be proven before a mailbox can be attached
-- to it. SSO arrives already proven — Google and Microsoft have done the work
-- — so only email-and-password signups need the code.

alter table public.users
  add column if not exists verified_at timestamptz,
  add column if not exists signup_ip   inet;

comment on column public.users.verified_at is
  'When the address was proven. Null means no mailbox may be connected yet.';

-- Anyone who arrived before this existed got in through SSO, which is proof.
update public.users set verified_at = created_at where verified_at is null;

create table if not exists public.email_verifications (
  user_id      uuid        primary key references auth.users(id) on delete cascade,
  code_hash    text        not null,
  expires_at   timestamptz not null,
  attempts     int         not null default 0,
  last_sent_at timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

alter table public.email_verifications enable row level security;
revoke all on public.email_verifications from anon, authenticated;

comment on table public.email_verifications is
  'Pending six-digit codes. Hashed: a leaked backup should not be a set of '
  'working codes. Service role only.';

/**
 * Checks a code and consumes an attempt.
 *
 * All of it in one statement so a client cannot race the attempt counter by
 * firing guesses in parallel — that is precisely how a six-digit code gets
 * brute-forced.
 */
create or replace function public.verify_email_code(
  p_user_id uuid,
  p_hash    text,
  p_max     int default 5
)
returns table (ok boolean, reason text)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row public.email_verifications;
begin
  select * into v_row from public.email_verifications
   where user_id = p_user_id for update;

  if not found then
    return query select false, 'no_code'; return;
  end if;
  if v_row.expires_at < now() then
    delete from public.email_verifications where user_id = p_user_id;
    return query select false, 'expired'; return;
  end if;
  if v_row.attempts >= p_max then
    return query select false, 'too_many'; return;
  end if;

  update public.email_verifications
     set attempts = attempts + 1
   where user_id = p_user_id;

  if v_row.code_hash <> p_hash then
    return query select false, 'wrong'; return;
  end if;

  delete from public.email_verifications where user_id = p_user_id;
  update public.users set verified_at = now() where id = p_user_id;
  return query select true, 'ok';
end;
$$;

revoke execute on function public.verify_email_code(uuid, text, int)
  from public, anon, authenticated;
grant execute on function public.verify_email_code(uuid, text, int) to service_role;

/**
 * An account that never proved its address is not a user, it is litter — and
 * on the free Supabase tier it is litter that counts against row limits.
 */
create or replace function public.purge_unverified_accounts(p_days int default 7)
returns int
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_id    uuid;
  v_count int := 0;
begin
  for v_id in
    select u.id from public.users u
     where u.verified_at is null
       and u.created_at < now() - make_interval(days => p_days)
       -- Never touch an account that got as far as connecting something.
       and not exists (select 1 from public.mailboxes m where m.user_id = u.id)
  loop
    perform set_config('mailsort.purging', 'on', true);
    delete from auth.users where id = v_id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.purge_unverified_accounts(int)
  from public, anon, authenticated;
grant execute on function public.purge_unverified_accounts(int) to service_role;
