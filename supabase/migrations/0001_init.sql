-- =====================================================================
-- Mailsort :: 0001 core schema
-- Every tenant-scoped table carries org_id. Personal users are an org of one.
-- =====================================================================

create extension if not exists "pgcrypto";
create extension if not exists "citext";
create extension if not exists "pg_trgm";
create extension if not exists "supabase_vault" with schema vault;

-- ---------------------------------------------------------------------
-- enums
-- ---------------------------------------------------------------------
create type org_kind          as enum ('personal','creator','accountant','business');
create type org_role          as enum ('owner','admin','member');
create type mail_provider     as enum ('gmail','outlook','imap');
create type mailbox_kind      as enum ('personal','shared');
create type mailbox_status    as enum ('connecting','active','needs_reauth','paused','disconnected');
create type onboarding_state  as enum ('pending','scanning','planning','confirmed','backfilling','ready');
create type folder_kind       as enum ('system','managed','review','user');
create type folder_origin     as enum ('user','ai','template','provider');
create type rule_scope        as enum ('org','mailbox','personal');
create type rule_origin       as enum ('user','ai','learned','template');
create type decision_source   as enum ('rule','cache','ai','manual','backfill');
create type decision_status   as enum ('pending','applied','review','skipped','failed','undone');
create type job_status        as enum ('queued','running','paused','completed','failed','cancelled');
create type actor_type        as enum ('user','system','ai');
create type sub_status        as enum ('active','expiring','expired','failed');
create type billing_plan      as enum ('free','pro','creator','team');

-- ---------------------------------------------------------------------
-- shared trigger: keep updated_at honest
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------
-- orgs / users / memberships
-- ---------------------------------------------------------------------
create table public.orgs (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  slug         citext not null unique,
  kind         org_kind not null default 'personal',
  is_personal  boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger orgs_touch before update on public.orgs
  for each row execute function public.touch_updated_at();

create table public.users (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       citext not null,
  full_name   text,
  avatar_url  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger users_touch before update on public.users
  for each row execute function public.touch_updated_at();
create index users_email_idx on public.users (email);

create table public.memberships (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs(id) on delete cascade,
  user_id    uuid not null references public.users(id) on delete cascade,
  role       org_role not null default 'member',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create trigger memberships_touch before update on public.memberships
  for each row execute function public.touch_updated_at();
create index memberships_user_idx on public.memberships (user_id);
create index memberships_org_idx  on public.memberships (org_id);

-- ---------------------------------------------------------------------
-- mailboxes
-- ---------------------------------------------------------------------
create table public.mailboxes (
  id                      uuid primary key default gen_random_uuid(),
  org_id                  uuid not null references public.orgs(id) on delete cascade,
  -- owning user; null for org-level shared mailboxes (info@, billing@)
  user_id                 uuid references public.users(id) on delete set null,
  provider                mail_provider not null,
  kind                    mailbox_kind not null default 'personal',
  email_address           citext not null,
  display_name            text,
  -- google `sub` / microsoft `oid`; for shared mailboxes the delegated identity
  provider_account_id     text not null,
  provider_tenant_id      text,
  scopes                  text[] not null default '{}',
  status                  mailbox_status not null default 'connecting',
  onboarding_state        onboarding_state not null default 'pending',
  sort_enabled            boolean not null default false,
  auto_create_folders     boolean not null default true,
  min_emails_for_folder   int not null default 2 check (min_emails_for_folder >= 1),
  confidence_threshold    numeric(3,2) not null default 0.85
                            check (confidence_threshold between 0 and 1),
  -- provider id of the "Review" destination, resolved after folder creation
  review_folder_id        uuid,
  last_synced_at          timestamptz,
  last_error              text,
  connected_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (org_id, provider, provider_account_id, email_address)
);
create trigger mailboxes_touch before update on public.mailboxes
  for each row execute function public.touch_updated_at();
create index mailboxes_org_idx  on public.mailboxes (org_id);
create index mailboxes_user_idx on public.mailboxes (user_id);
create index mailboxes_active_idx on public.mailboxes (status) where status = 'active';

-- ---------------------------------------------------------------------
-- oauth_tokens :: no row ever leaves the server.
-- Token material lives in Vault; we keep only the secret ids.
-- ---------------------------------------------------------------------
create table public.oauth_tokens (
  id                       uuid primary key default gen_random_uuid(),
  org_id                   uuid not null references public.orgs(id) on delete cascade,
  mailbox_id               uuid not null unique references public.mailboxes(id) on delete cascade,
  provider                 mail_provider not null,
  refresh_token_secret_id  uuid not null,
  access_token_secret_id   uuid,
  access_token_expires_at  timestamptz,
  scopes                   text[] not null default '{}',
  tenant_id                text,
  last_refreshed_at        timestamptz,
  refresh_failure_count    int not null default 0,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create trigger oauth_tokens_touch before update on public.oauth_tokens
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- folders (gmail labels / graph folders, mirrored)
-- ---------------------------------------------------------------------
create table public.folders (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.orgs(id) on delete cascade,
  mailbox_id         uuid not null references public.mailboxes(id) on delete cascade,
  parent_id          uuid references public.folders(id) on delete cascade,
  provider_folder_id text,
  name               text not null,
  -- full path with '/' separators, matching Gmail nested-label syntax
  path               text not null,
  kind               folder_kind not null default 'managed',
  origin             folder_origin not null default 'ai',
  is_active          boolean not null default true,
  message_count      int not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (mailbox_id, path)
);
create trigger folders_touch before update on public.folders
  for each row execute function public.touch_updated_at();
create unique index folders_provider_id_idx
  on public.folders (mailbox_id, provider_folder_id)
  where provider_folder_id is not null;
create index folders_org_idx on public.folders (org_id);
create index folders_path_trgm_idx on public.folders using gin (path gin_trgm_ops);

alter table public.mailboxes
  add constraint mailboxes_review_folder_fk
  foreign key (review_folder_id) references public.folders(id) on delete set null;

-- ---------------------------------------------------------------------
-- rules :: deterministic, always win over cache + AI
-- ---------------------------------------------------------------------
create table public.rules (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs(id) on delete cascade,
  -- null mailbox_id = applies to every mailbox in the org
  mailbox_id  uuid references public.mailboxes(id) on delete cascade,
  scope       rule_scope not null default 'mailbox',
  name        text not null,
  description text,
  priority    int not null default 100,
  enabled     boolean not null default true,
  -- { "match": "all"|"any", "conditions": [{ field, op, value }] }
  conditions  jsonb not null,
  -- { "type": "move", "folder_path": "Brand Deals" }
  action      jsonb not null,
  origin      rule_origin not null default 'user',
  created_by  uuid references public.users(id) on delete set null,
  hit_count   int not null default 0,
  last_hit_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger rules_touch before update on public.rules
  for each row execute function public.touch_updated_at();
create index rules_lookup_idx on public.rules (org_id, mailbox_id, enabled, priority);

-- ---------------------------------------------------------------------
-- sender_cache :: skip the LLM for senders we already understand
-- ---------------------------------------------------------------------
create table public.sender_cache (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs(id) on delete cascade,
  mailbox_id    uuid not null references public.mailboxes(id) on delete cascade,
  sender_email  citext not null,
  sender_domain citext not null,
  folder_path   text not null,
  folder_id     uuid references public.folders(id) on delete cascade,
  confidence    numeric(3,2) not null check (confidence between 0 and 1),
  decided_by    decision_source not null default 'ai',
  hit_count     int not null default 0,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (mailbox_id, sender_email)
);
create trigger sender_cache_touch before update on public.sender_cache
  for each row execute function public.touch_updated_at();
create index sender_cache_domain_idx on public.sender_cache (mailbox_id, sender_domain);

-- ---------------------------------------------------------------------
-- email_decisions :: the audit trail that powers the activity feed + undo.
-- Metadata only. Never a body, never a snippet.
-- ---------------------------------------------------------------------
create table public.email_decisions (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs(id) on delete cascade,
  mailbox_id          uuid not null references public.mailboxes(id) on delete cascade,
  provider_message_id text not null,
  provider_thread_id  text,
  sender_email        citext,
  sender_domain       citext,
  subject             text,
  received_at         timestamptz,
  from_folder_path    text,
  from_provider_ids   text[] not null default '{}',
  to_folder_path      text,
  to_folder_id        uuid references public.folders(id) on delete set null,
  suggested_path      text,
  source              decision_source not null,
  rule_id             uuid references public.rules(id) on delete set null,
  confidence          numeric(3,2),
  reason              text,
  status              decision_status not null default 'pending',
  batch_id            uuid,
  applied_at          timestamptz,
  undone_at           timestamptz,
  error               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- idempotency: one live decision per provider message
  unique (mailbox_id, provider_message_id)
);
create trigger email_decisions_touch before update on public.email_decisions
  for each row execute function public.touch_updated_at();
create index email_decisions_feed_idx on public.email_decisions (mailbox_id, created_at desc);
create index email_decisions_org_feed_idx on public.email_decisions (org_id, created_at desc);
create index email_decisions_batch_idx on public.email_decisions (batch_id) where batch_id is not null;
create index email_decisions_review_idx on public.email_decisions (mailbox_id, status)
  where status = 'review';

-- ---------------------------------------------------------------------
-- corrections :: the learning loop
-- ---------------------------------------------------------------------
create table public.corrections (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs(id) on delete cascade,
  mailbox_id          uuid not null references public.mailboxes(id) on delete cascade,
  decision_id         uuid references public.email_decisions(id) on delete set null,
  provider_message_id text not null,
  sender_email        citext,
  sender_domain       citext,
  from_folder_path    text,
  to_folder_path      text not null,
  detected_via        text not null default 'app' check (detected_via in ('app','sync')),
  prompted            boolean not null default false,
  dismissed           boolean not null default false,
  rule_id             uuid references public.rules(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create trigger corrections_touch before update on public.corrections
  for each row execute function public.touch_updated_at();
create index corrections_mailbox_idx on public.corrections (mailbox_id, created_at desc);

-- ---------------------------------------------------------------------
-- backfill_jobs :: last 14 days, newest first
-- ---------------------------------------------------------------------
create table public.backfill_jobs (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs(id) on delete cascade,
  mailbox_id      uuid not null references public.mailboxes(id) on delete cascade,
  status          job_status not null default 'queued',
  window_days     int not null default 14,
  window_start    timestamptz not null,
  total_estimated int not null default 0,
  processed       int not null default 0,
  sorted          int not null default 0,
  needs_review    int not null default 0,
  skipped         int not null default 0,
  failed          int not null default 0,
  page_cursor     text,
  inngest_run_id  text,
  error           text,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create trigger backfill_jobs_touch before update on public.backfill_jobs
  for each row execute function public.touch_updated_at();
create index backfill_jobs_mailbox_idx on public.backfill_jobs (mailbox_id, created_at desc);
create unique index backfill_jobs_one_active_idx on public.backfill_jobs (mailbox_id)
  where status in ('queued','running','paused');

-- ---------------------------------------------------------------------
-- provider_subscriptions :: gmail watch / graph subscriptions + delta state
-- ---------------------------------------------------------------------
create table public.provider_subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references public.orgs(id) on delete cascade,
  mailbox_id           uuid not null references public.mailboxes(id) on delete cascade,
  provider             mail_provider not null,
  -- graph subscription id; for gmail this is the watch's topic registration
  subscription_id      text,
  resource             text,
  client_state         text,
  -- gmail history cursor / graph delta link
  history_id           text,
  delta_link           text,
  expires_at           timestamptz,
  status               sub_status not null default 'active',
  renew_failure_count  int not null default 0,
  last_renewed_at      timestamptz,
  last_delta_at        timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (mailbox_id, provider)
);
create trigger provider_subscriptions_touch before update on public.provider_subscriptions
  for each row execute function public.touch_updated_at();
create index provider_subscriptions_expiry_idx
  on public.provider_subscriptions (expires_at) where status = 'active';

-- ---------------------------------------------------------------------
-- billing
-- ---------------------------------------------------------------------
create table public.billing (
  id                        uuid primary key default gen_random_uuid(),
  org_id                    uuid not null unique references public.orgs(id) on delete cascade,
  plan                      billing_plan not null default 'free',
  stripe_customer_id        text unique,
  stripe_subscription_id    text unique,
  stripe_price_id           text,
  status                    text not null default 'active',
  seats                     int not null default 1,
  cancel_at_period_end      boolean not null default false,
  current_period_start      timestamptz,
  current_period_end        timestamptz,
  -- rolling usage window for plan limits
  usage_period_start        timestamptz not null default date_trunc('month', now()),
  emails_sorted_in_period   int not null default 0,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);
create trigger billing_touch before update on public.billing
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- audit_log :: append only
-- ---------------------------------------------------------------------
create table public.audit_log (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs(id) on delete cascade,
  actor_user_id  uuid references public.users(id) on delete set null,
  actor_type     actor_type not null default 'user',
  action         text not null,
  target_type    text,
  target_id      text,
  metadata       jsonb not null default '{}'::jsonb,
  ip_address     inet,
  user_agent     text,
  created_at     timestamptz not null default now()
);
create index audit_log_org_idx on public.audit_log (org_id, created_at desc);
