-- IMAP mailboxes (Yahoo first) connect with an app password: a credential for
-- the whole mailbox, not a scoped, revocable token. It is held to a stricter
-- standard than oauth_tokens:
--
--   * Encrypted by services/imap-poller with AES-256-GCM before it arrives.
--     The key lives only in the poller's environment; nothing here, and
--     nothing in the Worker, can decrypt it.
--   * Not readable by service_role. oauth_tokens is service_role-only; this
--     table is not even that. A leaked Worker key yields no ciphertext.
--   * Readable by one role, mailsort_imap, which the poller logs in as and
--     which can see nothing else of value.
--   * Deleted with the mailbox (cascade) and by purge_mailbox_secrets, which
--     both disconnect paths already call first.
--
-- Idempotent throughout, like 0022 and 0023, so a re-run is harmless.

-- ---------------------------------------------------------------------
-- The poller's role. NOLOGIN here; a human gives it a password once:
--   alter role mailsort_imap with login password '<generated>';
-- (see DEPLOYMENT.md). No password in a migration, ever.
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mailsort_imap') then
    create role mailsort_imap nologin noinherit;
  end if;
end $$;

grant usage on schema public to mailsort_imap;

-- ---------------------------------------------------------------------
-- imap_credentials :: ciphertext only, one row per mailbox
-- ---------------------------------------------------------------------
create table if not exists public.imap_credentials (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs(id) on delete cascade,
  mailbox_id            uuid not null unique references public.mailboxes(id) on delete cascade,
  -- presets.json id; host and port are copied so a preset edit never
  -- silently repoints a connected mailbox at a different server
  preset                text not null,
  host                  text not null,
  port                  int not null check (port between 1 and 65535),
  username              text not null,
  -- AES-256-GCM. The mailbox id is bound in as associated data, so a row's
  -- ciphertext copied onto another mailbox fails to decrypt.
  password_ciphertext   bytea not null,
  password_iv           bytea not null check (octet_length(password_iv) = 12),
  password_tag          bytea not null check (octet_length(password_tag) = 16),
  key_version           smallint not null default 1,
  -- consecutive logins the server refused; five marks the mailbox needs_reauth
  auth_failure_count    int not null default 0,
  last_auth_failure_at  timestamptz,
  last_login_at         timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

drop trigger if exists imap_credentials_touch on public.imap_credentials;
create trigger imap_credentials_touch before update on public.imap_credentials
  for each row execute function public.touch_updated_at();

alter table public.imap_credentials enable row level security;
-- Force: RLS applies to the table owner too, so only an explicit policy opens it.
alter table public.imap_credentials force row level security;

revoke all on public.imap_credentials from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.imap_credentials to mailsort_imap;

drop policy if exists imap_poller_credentials on public.imap_credentials;
create policy imap_poller_credentials on public.imap_credentials
  for all to mailsort_imap using (true) with check (true);

-- ---------------------------------------------------------------------
-- imap_poll_state :: the poller's cursor and bookkeeping per mailbox.
-- Kept out of provider_subscriptions so that table stays service_role only.
-- ---------------------------------------------------------------------
create table if not exists public.imap_poll_state (
  mailbox_id            uuid primary key references public.mailboxes(id) on delete cascade,
  org_id                uuid not null references public.orgs(id) on delete cascade,
  -- ImapCursor from src/lib/providers/types.ts
  cursor                jsonb not null default '{"kind":"imap","inbox":null,"polledAt":null}'::jsonb,
  -- a lease, so two poller instances (a rolling deploy) never poll one mailbox at once
  lease_holder          text,
  lease_until           timestamptz,
  last_polled_at        timestamptz,
  last_error            text,
  consecutive_failures  int not null default 0,
  updated_at            timestamptz not null default now()
);

drop trigger if exists imap_poll_state_touch on public.imap_poll_state;
create trigger imap_poll_state_touch before update on public.imap_poll_state
  for each row execute function public.touch_updated_at();

alter table public.imap_poll_state enable row level security;
alter table public.imap_poll_state force row level security;

revoke all on public.imap_poll_state from public, anon, authenticated;
grant select on public.imap_poll_state to service_role;
grant select, insert, update, delete on public.imap_poll_state to mailsort_imap;

drop policy if exists imap_poller_state on public.imap_poll_state;
create policy imap_poller_state on public.imap_poll_state
  for all to mailsort_imap using (true) with check (true);

-- ---------------------------------------------------------------------
-- What the poller may see of mailboxes: IMAP ones, and only the columns it
-- needs to decide whether to poll.
-- ---------------------------------------------------------------------
revoke all on public.mailboxes from mailsort_imap;
grant select (id, org_id, provider, email_address, status, sort_enabled, onboarding_state)
  on public.mailboxes to mailsort_imap;

drop policy if exists imap_poller_mailboxes on public.mailboxes;
create policy imap_poller_mailboxes on public.mailboxes
  for select to mailsort_imap using (provider = 'imap');

-- ---------------------------------------------------------------------
-- Disconnecting destroys the credential in the same call that destroys
-- OAuth tokens, so neither disconnect path needs to know about IMAP.
-- ---------------------------------------------------------------------
create or replace function public.purge_mailbox_secrets(p_mailbox_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare t record;
begin
  for t in select refresh_token_secret_id, access_token_secret_id
           from public.oauth_tokens where mailbox_id = p_mailbox_id
  loop
    if t.refresh_token_secret_id is not null then
      delete from vault.secrets where id = t.refresh_token_secret_id;
    end if;
    if t.access_token_secret_id is not null then
      delete from vault.secrets where id = t.access_token_secret_id;
    end if;
  end loop;
  delete from public.oauth_tokens where mailbox_id = p_mailbox_id;
  delete from public.imap_credentials where mailbox_id = p_mailbox_id;
  delete from public.imap_poll_state where mailbox_id = p_mailbox_id;
end $$;

revoke all on function public.purge_mailbox_secrets(uuid) from public, anon, authenticated;
grant execute on function public.purge_mailbox_secrets(uuid) to service_role;
