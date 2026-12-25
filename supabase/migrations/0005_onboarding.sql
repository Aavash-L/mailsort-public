-- =====================================================================
-- Mailsort :: 0005 onboarding sessions
--
-- The scan, the conversation and the plan the user is editing all live here
-- until they confirm. Metadata only: sender domains, counts and subjects.
-- No message bodies, ever.
-- =====================================================================

create type onboarding_status as enum (
  'scanning', 'scanned', 'drafting', 'ready', 'applying', 'applied', 'failed'
);

create table public.onboarding_sessions (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs(id) on delete cascade,
  mailbox_id     uuid not null unique references public.mailboxes(id) on delete cascade,
  status         onboarding_status not null default 'scanning',
  -- { windowDays, messagesScanned, clusters: [...] }
  scan           jsonb not null default '{}'::jsonb,
  -- The Organization Plan the user is editing. Shape enforced in the app.
  plan           jsonb,
  -- [{ role, content, at }] — the plain-English conversation, not email content
  messages       jsonb not null default '[]'::jsonb,
  scanned_at     timestamptz,
  confirmed_at   timestamptz,
  error          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create trigger onboarding_sessions_touch before update on public.onboarding_sessions
  for each row execute function public.touch_updated_at();
create index onboarding_sessions_org_idx on public.onboarding_sessions (org_id);

alter table public.onboarding_sessions enable row level security;

create policy onboarding_sessions_select on public.onboarding_sessions
  for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

create policy onboarding_sessions_update on public.onboarding_sessions
  for update to authenticated
  using (public.auth_can_access_mailbox(mailbox_id))
  with check (public.auth_can_access_mailbox(mailbox_id));

-- ---------------------------------------------------------------------
-- Graph tracks changes per folder, so one delta link per mailbox is not
-- enough. Gmail keeps using history_id; this carries the whole cursor as
-- the adapters model it.
-- ---------------------------------------------------------------------
alter table public.provider_subscriptions
  add column delta_state jsonb not null default '{}'::jsonb;

comment on column public.provider_subscriptions.delta_state is
  'Opaque DeltaCursor from the provider adapter. Gmail: {kind,historyId}. Outlook: {kind,links:{folderId:deltaLink}}.';
