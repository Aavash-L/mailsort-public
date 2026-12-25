import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { KeyRing, generateKeySpec } from "../src/crypto";
import { AUTH_FAILURE_LIMIT, ImapStore, type Queryable } from "../src/store";

/**
 * Migration 0024 and every statement ImapStore issues, run against real
 * Postgres (PGlite). Earlier migrations need Supabase's auth and vault
 * schemas, so a stub of just the tables 0024 touches stands in for them.
 */

const MIGRATION = readFileSync(
  path.resolve(import.meta.dirname, "../../../supabase/migrations/0024_imap_credentials.sql"),
  "utf8",
);

const STUB = `
  create role anon; create role authenticated; create role service_role;
  -- What Supabase does: every new table in public is granted to all three.
  -- 0024 has to revoke, and this makes the tests prove that it does.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create schema vault;
  create table vault.secrets (id uuid primary key default gen_random_uuid());
  create type mail_provider as enum ('gmail','outlook','imap');
  create or replace function public.touch_updated_at() returns trigger
    language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
  create table public.orgs (id uuid primary key default gen_random_uuid());
  create table public.mailboxes (
    id uuid primary key default gen_random_uuid(),
    org_id uuid not null references public.orgs(id) on delete cascade,
    user_id uuid,
    provider mail_provider not null,
    email_address text not null,
    status text not null default 'active',
    sort_enabled boolean not null default true,
    onboarding_state text not null default 'ready'
  );
  alter table public.mailboxes enable row level security;
  grant select, insert, update, delete on public.mailboxes to service_role;
  create table public.oauth_tokens (
    mailbox_id uuid primary key references public.mailboxes(id) on delete cascade,
    refresh_token_secret_id uuid, access_token_secret_id uuid
  );
`;

const ORG = "00000000-0000-0000-0000-00000000000a";
const YAHOO = "00000000-0000-0000-0000-000000000001";
const YAHOO_2 = "00000000-0000-0000-0000-000000000002";
const GMAIL = "00000000-0000-0000-0000-000000000003";
const SERVER = { preset: "yahoo", host: "imap.mail.yahoo.com", port: 993 };
const PASSWORD = "abcdefghijklmnop";

let db: PGlite;
let keys: KeyRing;

/** Runs every statement as the poller's role, as production does. */
function asPoller(): Queryable {
  return {
    async query(text, params) {
      await db.exec("set role mailsort_imap");
      try {
        const result = await db.query(text, params as unknown[]);
        return { rows: result.rows as never[] };
      } finally {
        await db.exec("reset role");
      }
    },
  };
}

async function as(role: string, sql: string) {
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql);
  } finally {
    await db.exec("reset role");
  }
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIGRATION);
  // Idempotent: the next db:push may run it again.
  await db.exec(MIGRATION);
  await db.query(`insert into public.orgs (id) values ($1)`, [ORG]);
  for (const [id, provider] of [[YAHOO, "imap"], [YAHOO_2, "imap"], [GMAIL, "gmail"]]) {
    await db.query(
      `insert into public.mailboxes (id, org_id, provider, email_address) values ($1, $2, $3, $4)`,
      [id, ORG, provider, `${id}@example.com`],
    );
  }
  keys = new KeyRing(generateKeySpec());
});

describe("credentials", () => {
  it("round-trips a password that is stored only as ciphertext", async () => {
    const store = new ImapStore(asPoller(), keys);
    await store.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "me@yahoo.com", password: PASSWORD });

    const credential = await store.credential(YAHOO);
    expect(credential?.password()).toBe(PASSWORD);

    const raw = await db.query<{ row: string }>(`select row_to_json(c)::text as row from public.imap_credentials c`);
    expect(raw.rows[0]!.row).not.toContain(PASSWORD);
    expect(raw.rows[0]!.row).not.toContain(Buffer.from(PASSWORD).toString("hex"));
  });

  it("refuses ciphertext copied onto another mailbox", async () => {
    const store = new ImapStore(asPoller(), keys);
    await store.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD });
    await store.saveCredential({ mailboxId: YAHOO_2, orgId: ORG, server: SERVER, username: "b", password: "other" });
    await db.exec(`
      update public.imap_credentials t set
        password_ciphertext = s.password_ciphertext, password_iv = s.password_iv, password_tag = s.password_tag
      from public.imap_credentials s
      where s.mailbox_id = '${YAHOO}' and t.mailbox_id = '${YAHOO_2}'`);

    const stolen = await store.credential(YAHOO_2);
    expect(() => stolen!.password()).toThrow();
  });

  it("decrypts with an older key after rotation, and encrypts with the newest", async () => {
    const v1 = generateKeySpec(1);
    await new ImapStore(asPoller(), new KeyRing(v1)).saveCredential({
      mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD,
    });
    const rotated = new ImapStore(asPoller(), new KeyRing(`${v1},${generateKeySpec(2)}`));
    expect((await rotated.credential(YAHOO))!.password()).toBe(PASSWORD);

    await rotated.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD });
    const { rows } = await db.query<{ key_version: number }>(`select key_version from public.imap_credentials`);
    expect(rows[0]!.key_version).toBe(2);
  });

  it("is invisible to service_role, authenticated and anon", async () => {
    await new ImapStore(asPoller(), keys).saveCredential({
      mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD,
    });
    for (const role of ["service_role", "authenticated", "anon"]) {
      await expect(as(role, "select * from public.imap_credentials")).rejects.toThrow(/permission denied/);
    }
  });

  it("lets the poller see only IMAP mailboxes, and only the columns it needs", async () => {
    const visible = await as("mailsort_imap", "select id from public.mailboxes order by id");
    expect(visible.rows.map((r) => (r as { id: string }).id)).toEqual([YAHOO, YAHOO_2]);
    await expect(as("mailsort_imap", "select user_id from public.mailboxes")).rejects.toThrow(/permission denied/);
    await expect(as("mailsort_imap", "update public.mailboxes set status = 'x'")).rejects.toThrow(/permission denied/);
    await expect(as("mailsort_imap", "select * from public.oauth_tokens")).rejects.toThrow(/permission denied/);
  });

  it("is destroyed by purge_mailbox_secrets and by deleting the mailbox", async () => {
    const store = new ImapStore(asPoller(), keys);
    await store.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD });
    await store.saveCredential({ mailboxId: YAHOO_2, orgId: ORG, server: SERVER, username: "b", password: PASSWORD });
    await store.claimLease(YAHOO, ORG, "p1", 60_000);

    await db.exec("set role service_role");
    await db.query(`select public.purge_mailbox_secrets($1)`, [YAHOO]);
    await db.exec("reset role");
    expect(await store.credential(YAHOO)).toBeNull();
    const state = await db.query(`select 1 from public.imap_poll_state where mailbox_id = $1`, [YAHOO]);
    expect(state.rows).toHaveLength(0);

    await db.query(`delete from public.mailboxes where id = $1`, [YAHOO_2]);
    expect(await store.credential(YAHOO_2)).toBeNull();
  });

  it("counts refused logins, resets on success, and stops polling at the limit", async () => {
    const store = new ImapStore(asPoller(), keys);
    await store.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD });
    expect((await store.pollable()).map((m) => m.id)).toEqual([YAHOO]);

    expect(await store.recordLogin(YAHOO, false)).toBe(1);
    expect(await store.recordLogin(YAHOO, false)).toBe(2);
    expect(await store.recordLogin(YAHOO, true)).toBe(0);
    for (let i = 1; i <= AUTH_FAILURE_LIMIT; i++) expect(await store.recordLogin(YAHOO, false)).toBe(i);
    expect(await store.pollable()).toEqual([]);

    // A new password starts over.
    await store.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: "new" });
    expect((await store.pollable()).map((m) => m.id)).toEqual([YAHOO]);
  });

  it("does not poll a mailbox that is paused or needs reconnecting", async () => {
    const store = new ImapStore(asPoller(), keys);
    await store.saveCredential({ mailboxId: YAHOO, orgId: ORG, server: SERVER, username: "a", password: PASSWORD });
    await db.query(`update public.mailboxes set sort_enabled = false where id = $1`, [YAHOO]);
    expect(await store.pollable()).toEqual([]);
    await db.query(`update public.mailboxes set sort_enabled = true, status = 'needs_reauth' where id = $1`, [YAHOO]);
    expect(await store.pollable()).toEqual([]);
  });
});

describe("poll leases", () => {
  it("lets one holder at a time poll a mailbox", async () => {
    const store = new ImapStore(asPoller(), keys);
    expect(await store.claimLease(YAHOO, ORG, "instance-a", 60_000)).toBe(true);
    expect(await store.claimLease(YAHOO, ORG, "instance-b", 60_000)).toBe(false);
    expect(await store.claimLease(YAHOO, ORG, "instance-a", 60_000)).toBe(true);

    await store.releaseLease(YAHOO, "instance-b"); // not theirs to release
    expect(await store.claimLease(YAHOO, ORG, "instance-b", 60_000)).toBe(false);

    await store.releaseLease(YAHOO, "instance-a");
    expect(await store.claimLease(YAHOO, ORG, "instance-b", 60_000)).toBe(true);
  });

  it("frees a lease whose holder died", async () => {
    const store = new ImapStore(asPoller(), keys);
    expect(await store.claimLease(YAHOO, ORG, "dead", 1)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(await store.claimLease(YAHOO, ORG, "alive", 60_000)).toBe(true);
  });

  it("keeps the cursor and counts failures", async () => {
    const store = new ImapStore(asPoller(), keys);
    await store.claimLease(YAHOO, ORG, "a", 60_000);
    expect(await store.cursor(YAHOO)).toEqual({ kind: "imap", inbox: null, polledAt: null });

    const cursor = {
      kind: "imap" as const,
      inbox: { uidValidity: "18446744073709551615", lastUid: 42, unseen: [40, 41] },
      polledAt: "2026-09-19T12:00:00.000Z",
    };
    expect(await store.recordPoll(YAHOO, { ok: true, cursor })).toBe(0);
    // A 64-bit UIDVALIDITY survives as a string.
    expect(await store.cursor(YAHOO)).toEqual(cursor);

    expect(await store.recordPoll(YAHOO, { ok: false, error: "timeout" })).toBe(1);
    expect(await store.recordPoll(YAHOO, { ok: false, error: "timeout" })).toBe(2);
    await store.resetPollState(YAHOO);
    expect(await store.recordPoll(YAHOO, { ok: false, error: "x" })).toBe(1);
  });
});
