-- Usage metering that can be trusted.
--
-- Three problems with what came before:
--
--   * The count was a read-modify-write after a whole batch had been filed,
--     so two workers could lose each other's increments, and a crash between
--     filing and counting lost the lot. Live data shows the drift: one org
--     reads 260 sorted this period against 239 lifetime, which cannot happen
--     if both move together.
--   * A decision to leave a message alone — a rule that skips it — was filed
--     but never counted, so the number shown to a customer was not the number
--     of decisions made.
--   * The period was the calendar month. A subscription that renews on the
--     9th would have its allowance refilled on the 1st.
--
-- The model here is reserve -> commit, so a unit is held before any mail
-- moves and only becomes a counted email when the decision is durably
-- recorded, in the same transaction. A reservation that is never committed
-- is released. Idempotent throughout, like 0022-0025.

-- ---------------------------------------------------------------------
-- billing: units held but not yet committed, and a period that can follow
-- the subscription rather than the calendar.
-- ---------------------------------------------------------------------
alter table public.billing
  add column if not exists reserved_units int not null default 0,
  add column if not exists usage_period_end timestamptz;

comment on column public.billing.reserved_units is
  'Units held for decisions in flight. Quota = used + reserved, so two workers cannot both spend the last unit.';
comment on column public.billing.usage_period_end is
  'End of the current allowance window. Follows the Stripe period for a live subscription; the calendar month otherwise.';

-- ---------------------------------------------------------------------
-- Holding a unit before any mail moves.
-- ---------------------------------------------------------------------
create or replace function public.reserve_sorting_unit(
  p_org_id uuid,
  p_limit int,
  p_lifetime boolean default false
)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_ok boolean;
begin
  -- One statement, so the check and the hold cannot be separated by another
  -- worker. A null limit is an uncapped plan and always admits.
  update public.billing
     set reserved_units = reserved_units + 1
   where org_id = p_org_id
     and (
       p_limit is null
       or (case when p_lifetime then emails_sorted_lifetime else emails_sorted_in_period end)
          + reserved_units < p_limit
     )
  returning true into v_ok;

  return coalesce(v_ok, false);
end $$;

/** Give back a unit whose decision never happened. Never goes below zero. */
create or replace function public.release_sorting_unit(p_org_id uuid)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  update public.billing
     set reserved_units = greatest(0, reserved_units - 1)
   where org_id = p_org_id;
$$;

-- ---------------------------------------------------------------------
-- The decision and the count, in one transaction.
--
-- Counted exactly once per message: the unique index on
-- (mailbox_id, provider_message_id) is the guard, and a row that was already
-- settled returns counted=false however many times it is retried. A previous
-- failure is the one case that counts on a later attempt, because the first
-- attempt never counted it.
-- ---------------------------------------------------------------------
create or replace function public.commit_sorting_decision(p_decision jsonb)
returns table (decision_id uuid, counted boolean)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_org uuid := (p_decision->>'org_id')::uuid;
  v_mailbox uuid := (p_decision->>'mailbox_id')::uuid;
  v_message text := p_decision->>'provider_message_id';
  v_status decision_status := (p_decision->>'status')::decision_status;
  v_existing record;
  v_id uuid;
  v_counted boolean := false;
  -- A decision that settles a message: filed, sent to review, or deliberately
  -- left alone. A failure is not a decision, and neither is an undo.
  v_settles boolean := v_status in ('applied', 'review', 'skipped');
begin
  select id, status into v_existing
    from public.email_decisions
   where mailbox_id = v_mailbox and provider_message_id = v_message
     for update;

  if not found then
    insert into public.email_decisions (
      org_id, mailbox_id, provider_message_id, provider_thread_id,
      sender_email, sender_domain, subject, received_at,
      from_folder_path, from_provider_ids, to_folder_path, to_folder_id,
      suggested_path, source, rule_id, confidence, reason, status,
      batch_id, applied_at, error
    ) values (
      v_org, v_mailbox, v_message, p_decision->>'provider_thread_id',
      p_decision->>'sender_email', p_decision->>'sender_domain',
      p_decision->>'subject', (p_decision->>'received_at')::timestamptz,
      p_decision->>'from_folder_path',
      coalesce(array(select jsonb_array_elements_text(p_decision->'from_provider_ids')), '{}'),
      p_decision->>'to_folder_path', nullif(p_decision->>'to_folder_id','')::uuid,
      p_decision->>'suggested_path', (p_decision->>'source')::decision_source,
      nullif(p_decision->>'rule_id','')::uuid,
      nullif(p_decision->>'confidence','')::numeric, p_decision->>'reason', v_status,
      nullif(p_decision->>'batch_id','')::uuid,
      nullif(p_decision->>'applied_at','')::timestamptz, p_decision->>'error'
    )
    returning id into v_id;
    v_counted := v_settles;
  else
    v_id := v_existing.id;
    update public.email_decisions
       set provider_message_id = v_message,
           provider_thread_id = p_decision->>'provider_thread_id',
           sender_email = p_decision->>'sender_email',
           sender_domain = p_decision->>'sender_domain',
           subject = p_decision->>'subject',
           received_at = (p_decision->>'received_at')::timestamptz,
           from_folder_path = p_decision->>'from_folder_path',
           from_provider_ids =
             coalesce(array(select jsonb_array_elements_text(p_decision->'from_provider_ids')), from_provider_ids),
           to_folder_path = p_decision->>'to_folder_path',
           to_folder_id = nullif(p_decision->>'to_folder_id','')::uuid,
           suggested_path = p_decision->>'suggested_path',
           source = (p_decision->>'source')::decision_source,
           rule_id = nullif(p_decision->>'rule_id','')::uuid,
           confidence = nullif(p_decision->>'confidence','')::numeric,
           reason = p_decision->>'reason',
           status = v_status,
           batch_id = nullif(p_decision->>'batch_id','')::uuid,
           applied_at = nullif(p_decision->>'applied_at','')::timestamptz,
           error = p_decision->>'error'
     where id = v_id;
    -- Only a retry of something that failed can add to the count.
    v_counted := v_settles and v_existing.status = 'failed';
  end if;

  if v_counted then
    update public.billing
       set emails_sorted_in_period = emails_sorted_in_period + 1,
           emails_sorted_lifetime = emails_sorted_lifetime + 1,
           reserved_units = greatest(0, reserved_units - 1)
     where org_id = v_org;
  end if;

  return query select v_id, v_counted;
end $$;

-- ---------------------------------------------------------------------
-- What the model costs us. Internal only: never a customer billing unit.
-- Every call is recorded, including folder profiling and work that failed
-- after the tokens were spent.
-- ---------------------------------------------------------------------
create table if not exists public.ai_spend (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid references public.orgs(id) on delete set null,
  mailbox_id    uuid references public.mailboxes(id) on delete set null,
  -- classification | conversation | profiling
  kind          text not null,
  model         text not null,
  input_tokens  int not null default 0,
  output_tokens int not null default 0,
  cost_micros   bigint not null default 0,
  /** False when the tokens were spent but the work did not land. */
  succeeded     boolean not null default true,
  created_at    timestamptz not null default now()
);
create index if not exists ai_spend_org_day_idx on public.ai_spend (org_id, created_at desc);
create index if not exists ai_spend_day_idx on public.ai_spend (created_at desc);

alter table public.ai_spend enable row level security;
revoke all on public.ai_spend from anon, authenticated;
-- Explicit: from 30 October 2026 Supabase stops granting the Data API access
-- to new public tables, so a table the server writes through supabase-js has
-- to say so. Customers never read this one.
grant select, insert on public.ai_spend to service_role;

-- ---------------------------------------------------------------------
-- Daily ceilings. Reserved before a call, settled after, so a burst of
-- concurrent requests cannot all read "under the cap" and then blow past it.
-- The nil UUID row is the global total rather than any one organisation.
-- ---------------------------------------------------------------------
create table if not exists public.ai_spend_daily (
  day              date not null,
  -- '00000000-0000-0000-0000-000000000000' is the global row. No FK: that id
  -- belongs to no org, and a real org's deletion must not erase the day.
  org_id           uuid not null,
  reserved_micros  bigint not null default 0,
  spent_micros     bigint not null default 0,
  updated_at       timestamptz not null default now(),
  primary key (day, org_id)
);

alter table public.ai_spend_daily enable row level security;
revoke all on public.ai_spend_daily from anon, authenticated;
-- The admin page reads today's spend directly; the holds themselves are
-- written by the security-definer functions above.
grant select on public.ai_spend_daily to service_role;

/**
 * Holds `p_micros` against both the org's ceiling and the global one.
 * Returns 'ok', 'org_limit' or 'global_limit'. Caps come from configuration,
 * so they stay in one place in the application rather than two.
 */
create or replace function public.reserve_ai_spend(
  p_org_id uuid,
  p_micros bigint,
  p_org_cap bigint,
  p_global_cap bigint
)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_global uuid := '00000000-0000-0000-0000-000000000000';
  v_today date := (now() at time zone 'utc')::date;
  v_ok boolean;
begin
  insert into public.ai_spend_daily (day, org_id) values (v_today, p_org_id)
    on conflict (day, org_id) do nothing;
  insert into public.ai_spend_daily (day, org_id) values (v_today, v_global)
    on conflict (day, org_id) do nothing;

  update public.ai_spend_daily
     set reserved_micros = reserved_micros + p_micros, updated_at = now()
   where day = v_today and org_id = p_org_id
     and (p_org_cap is null or reserved_micros + spent_micros + p_micros <= p_org_cap)
  returning true into v_ok;
  if not coalesce(v_ok, false) then return 'org_limit'; end if;

  update public.ai_spend_daily
     set reserved_micros = reserved_micros + p_micros, updated_at = now()
   where day = v_today and org_id = v_global
     and (p_global_cap is null or reserved_micros + spent_micros + p_micros <= p_global_cap)
  returning true into v_ok;

  if not coalesce(v_ok, false) then
    -- Give the org's hold back: the call is not going to happen.
    update public.ai_spend_daily
       set reserved_micros = greatest(0, reserved_micros - p_micros)
     where day = v_today and org_id = p_org_id;
    return 'global_limit';
  end if;

  return 'ok';
end $$;

/** Releases the hold and records what the call actually cost. */
create or replace function public.settle_ai_spend(
  p_org_id uuid,
  p_reserved bigint,
  p_actual bigint
)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_global uuid := '00000000-0000-0000-0000-000000000000';
  v_today date := (now() at time zone 'utc')::date;
begin
  update public.ai_spend_daily
     set reserved_micros = greatest(0, reserved_micros - p_reserved),
         spent_micros = spent_micros + p_actual,
         updated_at = now()
   where day = v_today and org_id in (p_org_id, v_global);
end $$;

-- ---------------------------------------------------------------------
-- Stripe events, so a redelivery cannot refill an allowance twice or
-- restore an entitlement that has since changed.
-- ---------------------------------------------------------------------
create table if not exists public.stripe_events (
  id           text primary key,
  type         text not null,
  processed_at timestamptz not null default now()
);

alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;
-- No table grant on purpose: this is only ever touched through
-- claim_stripe_event, which runs as its owner.

/** True the first time an event id is seen, false on every redelivery. */
create or replace function public.claim_stripe_event(p_id text, p_type text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into public.stripe_events (id, type) values (p_id, p_type);
  return true;
exception when unique_violation then
  return false;
end $$;

-- ---------------------------------------------------------------------
-- Permissions: all of this is server-side work.
-- ---------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.reserve_sorting_unit(uuid, int, boolean)',
    'public.release_sorting_unit(uuid)',
    'public.commit_sorting_decision(jsonb)',
    'public.reserve_ai_spend(uuid, bigint, bigint, bigint)',
    'public.settle_ai_spend(uuid, bigint, bigint)',
    'public.claim_stripe_event(text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;
