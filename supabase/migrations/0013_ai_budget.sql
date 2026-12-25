-- Rate limiting and a budget for the calls that cost money.
--
-- Classifying mail is already bounded: it needs mail to arrive, and the plan
-- caps how much of it we sort. The conversational endpoints have no such
-- floor. Nothing stopped a signed-in account from calling the rule editor in
-- a loop, and each call is a Sonnet request with thinking enabled — measured
-- at ~2,650 cached input and ~290 output tokens, about half a cent. A script
-- hitting it as fast as it answers is a few dollars an hour of somebody
-- else's money.

-- ---------------------------------------------------------------------
-- A generic fixed-window counter. One row per (key, window), so the count
-- is a single atomic upsert rather than a read-then-write that two requests
-- can interleave on.
-- ---------------------------------------------------------------------
create table if not exists public.rate_limits (
  key           text        not null,
  window_start  timestamptz not null,
  count         int         not null default 0,
  primary key (key, window_start)
);

alter table public.rate_limits enable row level security;
-- No policies: service role only. Nothing about this is a user's to read.

comment on table public.rate_limits is
  'Fixed-window request counters. Service role only; swept by cron.';

/**
 * Counts one request against a window and says whether it is allowed.
 *
 * The insert happens either way, so a caller being refused still shows up in
 * the count — otherwise a client at the limit gets a free retry every time it
 * is turned away.
 */
create or replace function public.consume_rate_limit(
  p_key            text,
  p_window_seconds int,
  p_limit          int
)
returns table (allowed boolean, used int, resets_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_window_start timestamptz;
  v_count        int;
begin
  -- Floor the clock to the window, so every caller in the same window
  -- competes for the same row.
  v_window_start := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds
  );

  insert into public.rate_limits (key, window_start, count)
  values (p_key, v_window_start, 1)
  on conflict (key, window_start)
    do update set count = public.rate_limits.count + 1
  returning public.rate_limits.count into v_count;

  return query select
    v_count <= p_limit,
    v_count,
    v_window_start + make_interval(secs => p_window_seconds);
end;
$$;

revoke execute on function public.consume_rate_limit(text, int, int) from public;
grant  execute on function public.consume_rate_limit(text, int, int) to service_role;

/** Old windows are dead weight; nothing reads a window that has passed. */
create or replace function public.sweep_rate_limits()
returns int
language sql security definer set search_path = public, pg_temp
as $$
  with gone as (
    delete from public.rate_limits
    where window_start < now() - interval '1 day'
    returning 1
  )
  select count(*)::int from gone;
$$;

revoke execute on function public.sweep_rate_limits() from public;
grant  execute on function public.sweep_rate_limits() to service_role;

-- ---------------------------------------------------------------------
-- The budget itself, alongside the email allowance it mirrors: a lifetime
-- total for free accounts, a monthly one for paid.
-- ---------------------------------------------------------------------
alter table public.billing
  add column if not exists ai_requests_in_period int not null default 0,
  add column if not exists ai_requests_lifetime  int not null default 0;

comment on column public.billing.ai_requests_lifetime is
  'Conversational model calls ever made. The free allowance never refills.';
