import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.resolve(__dirname, "../supabase/migrations");

const sql = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"))
  .join("\n");

/** Tables that hold tenant data and must be isolated by org. */
const TENANT_TABLES = [
  "mailboxes",
  "oauth_tokens",
  "folders",
  "rules",
  "sender_cache",
  "email_decisions",
  "corrections",
  "backfill_jobs",
  "provider_subscriptions",
  "billing",
  "audit_log",
  "memberships",
];

const ALL_TABLES = [...TENANT_TABLES, "orgs", "users"];

function tableBody(name: string): string {
  const start = sql.indexOf(`create table public.${name} (`);
  expect(start, `table ${name} is not defined`).toBeGreaterThan(-1);
  const end = sql.indexOf("\n);", start);
  return sql.slice(start, end);
}

describe("schema", () => {
  it("defines every table named in the data model", () => {
    for (const table of ALL_TABLES) {
      expect(sql).toContain(`create table public.${table} (`);
    }
  });

  it("gives every tenant table an org_id foreign key that cascades", () => {
    for (const table of TENANT_TABLES) {
      const body = tableBody(table);
      expect(body, `${table} is missing org_id`).toMatch(
        /org_id\s+uuid not null (unique )?references public\.orgs\(id\) on delete cascade/,
      );
    }
  });

  it("makes email decisions idempotent per provider message", () => {
    expect(tableBody("email_decisions")).toContain(
      "unique (mailbox_id, provider_message_id)",
    );
  });

  it("allows only one active backfill per mailbox", () => {
    expect(sql).toContain(
      "create unique index backfill_jobs_one_active_idx on public.backfill_jobs (mailbox_id)",
    );
  });

  it("stores vault secret ids rather than token material", () => {
    const body = tableBody("oauth_tokens");
    expect(body).toContain("refresh_token_secret_id  uuid not null");
    expect(body).not.toMatch(/refresh_token\s+text/);
    expect(body).not.toMatch(/access_token\s+text/);
  });

  it("never adds a column that could hold a message body", () => {
    const forbidden = /\b(body|body_text|body_html|snippet|content|raw_message)\s+(text|jsonb|bytea)/;
    expect(sql).not.toMatch(forbidden);
  });
});

describe("row level security", () => {
  it("enables RLS with an explicit statement per table", () => {
    const enabled = [...sql.matchAll(/alter table public\.(\w+)\s+enable row level security/g)]
      .map((m) => m[1]);
    for (const table of ALL_TABLES) {
      expect(enabled, `RLS not enabled on ${table}`).toContain(table);
    }
  });

  it("denies client access to token material entirely", () => {
    expect(sql).toContain("revoke all on public.oauth_tokens from anon, authenticated;");
    // No policy may exist for oauth_tokens, or RLS would start granting reads.
    expect(sql).not.toMatch(/create policy \w+ on public\.oauth_tokens/);
  });

  it("keeps provider subscription state server side", () => {
    expect(sql).toContain(
      "revoke all on public.provider_subscriptions from anon, authenticated;",
    );
    expect(sql).not.toMatch(/create policy \w+ on public\.provider_subscriptions/);
  });

  it("holds IMAP app passwords tighter than OAuth tokens", () => {
    // Not even service_role: only the poller's own role can read the row.
    expect(sql).toContain(
      "revoke all on public.imap_credentials from public, anon, authenticated, service_role;",
    );
    expect(sql).toContain("alter table public.imap_credentials force row level security;");
    const policies = [...sql.matchAll(/create policy \w+ on public\.imap_credentials[\s\S]*?;/g)];
    expect(policies.length).toBeGreaterThan(0);
    for (const [policy] of policies) expect(policy).toContain("to mailsort_imap");
    // Ciphertext only; a plaintext column must never appear.
    expect(sql).not.toMatch(/imap_credentials[\s\S]{0,2000}\bpassword\s+text/);
    // Both disconnect paths call purge_mailbox_secrets first.
    const purge = sql.slice(sql.lastIndexOf("create or replace function public.purge_mailbox_secrets"));
    expect(purge.slice(0, 1200)).toContain("delete from public.imap_credentials where mailbox_id = p_mailbox_id;");
  });

  /**
   * From 30 October 2026 Supabase stops granting the Data API access to a new
   * public table automatically. A table the server reads or writes through
   * supabase-js therefore has to say so in the migration that creates it, or
   * it works in production and fails on a fresh project, a preview branch, or
   * a local db reset.
   */
  it("grants the server access to every table it reads through the Data API", () => {
    const serverTables = ["folder_profiles", "ai_spend", "ai_spend_daily", "imap_poll_state"];
    for (const table of serverTables) {
      expect(sql, table).toMatch(
        new RegExp(`grant [^;]*on public\\.${table} to[^;]*service_role`),
      );
    }
    // The exceptions, both deliberate: credentials the Worker must never read,
    // and a table only ever reached through a security-definer function.
    expect(sql).toMatch(/revoke all on public\.imap_credentials from[^;]*service_role/);
    expect(sql).not.toMatch(/grant [^;]*on public\.stripe_events to/);
  });

  it("scopes every select policy to org membership or mailbox access", () => {
    const policies = [
      ...sql.matchAll(
        /create policy (\w+) on public\.(\w+) for select to authenticated\s+using \(([\s\S]*?)\);/g,
      ),
    ];
    expect(policies.length).toBeGreaterThan(5);
    for (const [, name, , predicate] of policies) {
      const guarded =
        predicate.includes("auth_org_ids()") ||
        predicate.includes("auth_can_access_mailbox") ||
        predicate.includes("auth_is_org_admin") ||
        predicate.includes("auth.uid()");
      expect(guarded, `policy ${name} is not scoped`).toBe(true);
    }
  });

  it("restricts vault functions to the service role", () => {
    for (const fn of [
      "vault_store_secret",
      "vault_read_secret",
      "vault_update_secret",
      "vault_delete_secret",
      "purge_org",
    ]) {
      expect(sql).toContain(fn);
    }
    expect(sql).toContain("revoke all on function %s from public, anon, authenticated");
    expect(sql).toContain("grant execute on function %s to service_role");
  });

  it("uses security definer helpers so membership checks cannot recurse", () => {
    for (const fn of [
      "auth_org_ids",
      "auth_is_org_admin",
      "auth_can_access_mailbox",
    ]) {
      const decl = sql.slice(sql.indexOf(`create or replace function public.${fn}`));
      expect(decl.slice(0, 400)).toContain("security definer");
      expect(decl.slice(0, 400)).toContain("set search_path");
    }
  });
});
