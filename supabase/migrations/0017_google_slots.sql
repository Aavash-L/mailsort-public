-- Google caps an unverified project at 100 users who may ever grant access.
-- The cap is for the lifetime of the project and cannot be reset, so running
-- into it is not a setback — it is a wall that only verification removes.
--
-- Counting our own mailboxes would undercount badly: a user who disconnects,
-- or deletes their account entirely, has still spent one of the hundred.
-- Google does not give the slot back, so neither do we. This table is the
-- only record that outlives a purge, which is why it holds a hash rather than
-- the Google subject itself: enough to recognise an account we have already
-- counted, not enough to identify anyone from.
create table if not exists public.google_oauth_slots (
  subject_hash  text        primary key,
  first_seen_at timestamptz not null default now()
);

alter table public.google_oauth_slots enable row level security;
revoke all on public.google_oauth_slots from anon, authenticated;
-- No policies: service role only.

comment on table public.google_oauth_slots is
  'One row per distinct Google account ever granted access. Never deleted — '
  'Google does not return a slot when a user leaves. Holds a hash, not the subject.';

/**
 * Records a Google account against the cap and reports the total.
 *
 * Insert-then-count in one statement, because two people signing up at the
 * same moment must not both read 89 and both be admitted.
 */
create or replace function public.claim_google_slot(p_subject_hash text)
returns table (used int, first_time boolean)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_inserted boolean := false;
begin
  insert into public.google_oauth_slots (subject_hash)
  values (p_subject_hash)
  on conflict (subject_hash) do nothing;

  v_inserted := found;

  return query
    select count(*)::int, v_inserted from public.google_oauth_slots;
end;
$$;

create or replace function public.google_slots_used()
returns int
language sql stable security definer set search_path = public, pg_temp
as $$ select count(*)::int from public.google_oauth_slots $$;

revoke execute on function public.claim_google_slot(text) from public, anon, authenticated;
revoke execute on function public.google_slots_used()    from public, anon, authenticated;
grant  execute on function public.claim_google_slot(text) to service_role;
grant  execute on function public.google_slots_used()     to service_role;

-- ---------------------------------------------------------------------
-- People turned away at the cap, so the cap costs us a queue rather than
-- a stranger who never comes back.
-- ---------------------------------------------------------------------
create table if not exists public.waitlist (
  id         uuid primary key default gen_random_uuid(),
  email      citext      not null unique,
  provider   text        not null default 'google',
  created_at timestamptz not null default now(),
  notified_at timestamptz
);

alter table public.waitlist enable row level security;
revoke all on public.waitlist from anon, authenticated;

-- ---------------------------------------------------------------------
-- Operational alerts that must fire once and not once per request.
-- ---------------------------------------------------------------------
create table if not exists public.sent_alerts (
  key     text        primary key,
  sent_at timestamptz not null default now()
);

alter table public.sent_alerts enable row level security;
revoke all on public.sent_alerts from anon, authenticated;

/** True the first time it is called for a key, false every time after. */
create or replace function public.claim_alert(p_key text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into public.sent_alerts (key) values (p_key) on conflict do nothing;
  return found;
end;
$$;

revoke execute on function public.claim_alert(text) from public, anon, authenticated;
grant  execute on function public.claim_alert(text) to service_role;
