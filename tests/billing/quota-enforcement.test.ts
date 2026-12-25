import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { quotaFor } from "@/lib/billing/plans";
import { exhaustedMessage, WARN_AT } from "@/lib/billing/quota-notice";

/**
 * What happens at the line.
 *
 * The boundaries are worth pinning exactly, because "3,000 emails" is a
 * promise: 2,999 must sort, the 3,000th must sort, and the 3,001st must not.
 * The concurrency cases matter more: two workers reaching the last unit
 * together is the normal case on a busy mailbox, not an edge case.
 */

const MIGRATION = readFileSync(
  path.resolve(__dirname, "../../supabase/migrations/0026_usage_metering.sql"),
  "utf8",
);

const STUB = `
  create role anon; create role authenticated; create role service_role;
  create type decision_status as enum ('pending','applied','review','skipped','failed','undone');
  create type decision_source as enum ('rule','cache','ai','manual','backfill');
  create table public.orgs (id uuid primary key default gen_random_uuid());
  create table public.mailboxes (
    id uuid primary key default gen_random_uuid(),
    org_id uuid not null references public.orgs(id) on delete cascade
  );
  create table public.billing (
    id uuid primary key default gen_random_uuid(),
    org_id uuid not null unique references public.orgs(id) on delete cascade,
    plan text not null default 'free',
    emails_sorted_in_period int not null default 0,
    emails_sorted_lifetime int not null default 0,
    usage_period_start timestamptz not null default date_trunc('month', now())
  );
  create table public.email_decisions (
    id uuid primary key default gen_random_uuid(),
    org_id uuid not null references public.orgs(id) on delete cascade,
    mailbox_id uuid not null references public.mailboxes(id) on delete cascade,
    provider_message_id text not null,
    provider_thread_id text, sender_email text, sender_domain text, subject text,
    received_at timestamptz, from_folder_path text,
    from_provider_ids text[] not null default '{}',
    to_folder_path text, to_folder_id uuid, suggested_path text,
    source decision_source not null default 'ai', rule_id uuid,
    confidence numeric, reason text,
    status decision_status not null default 'pending',
    batch_id uuid, applied_at timestamptz, undone_at timestamptz, error text,
    created_at timestamptz not null default now(),
    unique (mailbox_id, provider_message_id)
  );
`;

const ORG = "00000000-0000-0000-0000-0000000000a1";
const MAILBOX = "00000000-0000-0000-0000-0000000000b1";
let db: PGlite;

async function setUsed(count: number) {
  await db.query("update public.billing set emails_sorted_in_period = $1 where org_id = $2", [
    count,
    ORG,
  ]);
}

async function reserve(limit: number | null, lifetime = false) {
  const { rows } = await db.query<{ reserve_sorting_unit: boolean }>(
    "select public.reserve_sorting_unit($1, $2, $3)",
    [ORG, limit, lifetime],
  );
  return rows[0]!.reserve_sorting_unit;
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIGRATION);
  await db.query("insert into public.orgs (id) values ($1)", [ORG]);
  await db.query("insert into public.mailboxes (id, org_id) values ($1, $2)", [MAILBOX, ORG]);
  await db.query("insert into public.billing (org_id, plan) values ($1, 'pro')", [ORG]);
});

describe("the boundary at 3,000", () => {
  it("sorts the 2,999th and the 3,000th, and stops at the 3,001st", async () => {
    await setUsed(2_998);
    expect(await reserve(3_000)).toBe(true); // 2,999th
    expect(await reserve(3_000)).toBe(true); // 3,000th
    expect(await reserve(3_000)).toBe(false); // 3,001st
  });

  it("reads as spent rather than negative when usage is already past the line", async () => {
    // A downgrade or a seat change can leave someone above their new limit.
    await setUsed(3_500);
    expect(await reserve(3_000)).toBe(false);
    expect(quotaFor({ plan: "pro", emailsSortedInPeriod: 3_500 })).toMatchObject({
      remaining: 0,
      exhausted: true,
    });
  });
});

describe("two workers competing for the last unit", () => {
  it("gives it to exactly one of them", async () => {
    await setUsed(2_999);

    // Both admissions are issued before either decision is recorded, which is
    // what a webhook and the sweep do to the same mailbox.
    const [first, second] = await Promise.all([reserve(3_000), reserve(3_000)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
  });

  it("does not let held units be spent twice by a burst of workers", async () => {
    await setUsed(2_990);
    const admissions = await Promise.all(Array.from({ length: 20 }, () => reserve(3_000)));
    expect(admissions.filter(Boolean)).toHaveLength(10);

    const { rows } = await db.query<{ reserved_units: number }>(
      "select reserved_units from public.billing where org_id = $1",
      [ORG],
    );
    expect(rows[0]!.reserved_units).toBe(10);
  });
});

describe("a provider failure after admission", () => {
  it("returns the unit, so a failed move does not cost the customer", async () => {
    await setUsed(2_999);
    expect(await reserve(3_000)).toBe(true);

    // The move threw; the sorter releases what it held.
    await db.query("select public.release_sorting_unit($1)", [ORG]);
    // Which means the retry can still be admitted.
    expect(await reserve(3_000)).toBe(true);
  });
});

describe("the free trial", () => {
  it("does not refill when a new month starts", async () => {
    await db.query(
      "update public.billing set plan = 'free', emails_sorted_lifetime = 100, emails_sorted_in_period = 0 where org_id = $1",
      [ORG],
    );
    expect(await reserve(100, true)).toBe(false);
  });

  it("says the trial is complete rather than talking about renewal", () => {
    const spent = quotaFor({ plan: "free", emailsSortedInPeriod: 0, emailsSortedLifetime: 100 });
    expect(spent.exhausted).toBe(true);
    expect(exhaustedMessage(spent)).toMatch(/free trial of 100 sorted emails is complete/i);
    expect(exhaustedMessage(spent)).not.toMatch(/renews/i);
  });

  it("tells a paid plan when sorting comes back", () => {
    const spent = quotaFor({ plan: "pro", emailsSortedInPeriod: 3_000 });
    expect(exhaustedMessage(spent)).toBe(
      "You've reached your sorting allowance. Sorting will resume when your allowance renews, or you can upgrade.",
    );
  });
});

describe("the warning threshold", () => {
  it("fires at four fifths of the allowance, not before", () => {
    expect(WARN_AT).toBe(0.8);
    const under = quotaFor({ plan: "pro", emailsSortedInPeriod: 2_399 });
    const over = quotaFor({ plan: "pro", emailsSortedInPeriod: 2_400 });
    expect(under.used / under.limit!).toBeLessThan(WARN_AT);
    expect(over.used / over.limit!).toBeGreaterThanOrEqual(WARN_AT);
  });
});
