-- Security events: failed sign-ins, lockouts, password resets.
--
-- audit_log cannot hold these. It is keyed on an org, and most of what is
-- worth recording here happens before anyone has proven who they are — a
-- wrong password names an address, not an account. So the address is kept
-- only as a hash: enough to see one address being hammered from many places,
-- without this table becoming a list of every address anyone ever typed.

create table if not exists public.security_events (
  id          bigint generated always as identity primary key,
  event       text not null,
  user_id     uuid references auth.users(id) on delete set null,
  email_hash  text,
  ip_address  inet,
  user_agent  text,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists security_events_created_idx
  on public.security_events (created_at desc);
create index if not exists security_events_email_idx
  on public.security_events (email_hash, created_at desc);

alter table public.security_events enable row level security;
-- No policies: only the service role reads or writes it. Supabase grants the
-- API roles ALL on new tables, and `revoke ... from public` does not undo
-- that (see 0015), so the revoke names them.
revoke all on public.security_events from anon, authenticated;

/**
 * How many times a key has been spent in the current window, without
 * spending it. The account lockout needs to ask "is this address locked?"
 * before a sign-in, and count only the attempts that fail.
 */
create or replace function public.rate_limit_used(
  p_key            text,
  p_window_seconds int
)
returns int
language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce((
    select count from public.rate_limits
     where key = p_key
       and window_start = to_timestamp(
         floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds
       )
  ), 0);
$$;

revoke execute on function public.rate_limit_used(text, int) from public;
revoke execute on function public.rate_limit_used(text, int) from anon, authenticated;
grant  execute on function public.rate_limit_used(text, int) to service_role;

/**
 * The nightly sweep now also ages out security events. Ninety days covers
 * any investigation that starts from a user's complaint; past that the rows
 * are only a record of who was near the site.
 */
create or replace function public.sweep_rate_limits()
returns int
language sql security definer set search_path = public, pg_temp
as $$
  with gone as (
    delete from public.rate_limits
    where window_start < now() - interval '1 day'
    returning 1
  ), aged as (
    delete from public.security_events
    where created_at < now() - interval '90 days'
    returning 1
  )
  select (select count(*) from gone)::int;
$$;

revoke execute on function public.sweep_rate_limits() from public;
revoke execute on function public.sweep_rate_limits() from anon, authenticated;
grant  execute on function public.sweep_rate_limits() to service_role;
