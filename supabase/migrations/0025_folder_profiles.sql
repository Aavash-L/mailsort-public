-- Mailsort reads the folders a person already has, and learns what each one
-- holds, so it files into their structure instead of one it invented.
--
-- Two parts:
--   * folders gains nothing structural — reconciliation reuses the existing
--     (mailbox_id, path) key and the `user` kind for folders we found rather
--     than created. We never rename, move or delete one; a folder that has
--     disappeared from the mailbox is marked inactive, not removed.
--   * folder_profiles holds what a folder means: one learned line, the sender
--     domains actually seen in it, and when we last looked.
--
-- Sampling is metadata only — sender, domain, subject. Never a body, and
-- nothing sampled is stored beyond the domains below.
--
-- Idempotent, like 0022-0024.

create table if not exists public.folder_profiles (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs(id) on delete cascade,
  mailbox_id    uuid not null references public.mailboxes(id) on delete cascade,
  folder_id     uuid not null unique references public.folders(id) on delete cascade,
  -- One line: "invoices and correspondence from Acme Corp".
  description   text not null,
  -- The domains that dominate this folder, most common first.
  top_domains   text[] not null default '{}',
  sample_count  int not null default 0,
  -- Set when the person corrects our reading; we then stop overwriting it.
  confirmed_by_user boolean not null default false,
  learned_at    timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

drop trigger if exists folder_profiles_touch on public.folder_profiles;
create trigger folder_profiles_touch before update on public.folder_profiles
  for each row execute function public.touch_updated_at();

create index if not exists folder_profiles_mailbox_idx
  on public.folder_profiles (mailbox_id);
create index if not exists folder_profiles_stale_idx
  on public.folder_profiles (learned_at);

alter table public.folder_profiles enable row level security;

revoke all on public.folder_profiles from anon, authenticated;

-- Readable by whoever can see the mailbox: these lines are shown during
-- setup so the person can correct a wrong reading. Writes stay server-side.
drop policy if exists folder_profiles_select on public.folder_profiles;
create policy folder_profiles_select on public.folder_profiles
  for select to authenticated
  using (public.auth_can_access_mailbox(mailbox_id));

grant select on public.folder_profiles to authenticated;

-- Explicit, because from 30 October 2026 Supabase no longer grants the Data
-- API access to a new public table automatically. Without this the server's
-- own reads and writes fail with "permission denied" on any project created
-- after that date — a new project, a preview branch, or a local db reset.
grant select, insert, update, delete on public.folder_profiles to service_role;
