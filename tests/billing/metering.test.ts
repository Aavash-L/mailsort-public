import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * Metering, run against real Postgres.
 *
 * What a customer is charged against has to be defensible, so these exercise
 * the functions themselves rather than a mock of them: a unit is held before
 * any mail moves, becomes a counted email only when the decision is durably
 * recorded, and is given back when the decision never happens. Retries do
 * not count twice, and two workers cannot both spend the last unit.
 */

const MIGRATION = readFileSync(
  path.resolve(__dirname, "../../supabase/migrations/0026_usage_metering.sql"),
  "utf8",
);

/** Just enough of the schema that 0026 touches. */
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
    provider_thread_id text,
    sender_email text, sender_domain text, subject text,
    received_at timestamptz,
    from_folder_path text, from_provider_ids text[] not null default '{}',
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
const OTHER_ORG = "00000000-0000-0000-0000-0000000000a2";
const MAILBOX = "00000000-0000-0000-0000-0000000000b1";
const OTHER_MAILBOX = "00000000-0000-0000-0000-0000000000b2";

let db: PGlite;

const decision = (overrides: Record<string, unknown> = {}) => ({
  org_id: ORG,
  mailbox_id: MAILBOX,
  provider_message_id: "msg-1",
  provider_thread_id: "t-1",
  sender_email: "news@shop.example",
  sender_domain: "shop.example",
  subject: "Your order",
  received_at: "2026-09-20T10:00:00Z",
  from_folder_path: "Inbox",
  from_provider_ids: ["INBOX"],
  to_folder_path: "Receipts",
  source: "ai",
  confidence: 0.92,
  reason: "receipt from a shop",
  status: "applied",
  applied_at: "2026-09-20T10:01:00Z",
  ...overrides,
});

async function commit(payload: Record<string, unknown>) {
  const { rows } = await db.query<{ decision_id: string; counted: boolean }>(
    "select * from public.commit_sorting_decision($1::jsonb)",
    [JSON.stringify(payload)],
  );
  return rows[0]!;
}

async function reserve(limit: number | null, lifetime = false, org = ORG) {
  const { rows } = await db.query<{ reserve_sorting_unit: boolean }>(
    "select public.reserve_sorting_unit($1, $2, $3)",
    [org, limit, lifetime],
  );
  return rows[0]!.reserve_sorting_unit;
}

async function counters(org = ORG) {
  const { rows } = await db.query<{
    emails_sorted_in_period: number;
    emails_sorted_lifetime: number;
    reserved_units: number;
  }>(
    "select emails_sorted_in_period, emails_sorted_lifetime, reserved_units from public.billing where org_id = $1",
    [org],
  );
  return rows[0]!;
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIGRATION);
  // Idempotent: the next db:push may run it again.
  await db.exec(MIGRATION);
  for (const [org, mailbox] of [
    [ORG, MAILBOX],
    [OTHER_ORG, OTHER_MAILBOX],
  ]) {
    await db.query("insert into public.orgs (id) values ($1)", [org]);
    await db.query("insert into public.mailboxes (id, org_id) values ($1, $2)", [mailbox, org]);
    await db.query("insert into public.billing (org_id) values ($1)", [org]);
  }
});

describe("counting a sorted email", () => {
  it("counts one unit for a message filed into a folder", async () => {
    const result = await commit(decision());
    expect(result.counted).toBe(true);
    expect(await counters()).toMatchObject({
      emails_sorted_in_period: 1,
      emails_sorted_lifetime: 1,
    });
  });

  it("counts a decision however it was reached", async () => {
    // A rule and the sender cache settle a message just as the model does;
    // the customer's allowance should not depend on which one answered.
    for (const [index, source] of ["rule", "cache", "ai"].entries()) {
      await commit(decision({ provider_message_id: `by-${source}`, source, status: index === 2 ? "review" : "applied" }));
    }
    expect((await counters()).emails_sorted_in_period).toBe(3);
  });

  it("counts a message deliberately left alone", async () => {
    // "Leave this sender's mail in the inbox" is a decision we made and
    // charged ourselves for; it was silently free before.
    const result = await commit(decision({ provider_message_id: "skipped-1", status: "skipped", to_folder_path: null }));
    expect(result.counted).toBe(true);
    expect((await counters()).emails_sorted_in_period).toBe(1);
  });

  it("does not count a failure", async () => {
    const result = await commit(decision({ provider_message_id: "bad-1", status: "failed", error: "provider said no" }));
    expect(result.counted).toBe(false);
    expect((await counters()).emails_sorted_in_period).toBe(0);
  });
});

describe("retries", () => {
  it("counts a message once however many times the job is retried", async () => {
    const first = await commit(decision());
    const second = await commit(decision());
    const third = await commit(decision());

    expect(first.counted).toBe(true);
    expect([second.counted, third.counted]).toEqual([false, false]);
    expect(first.decision_id).toBe(second.decision_id);
    expect((await counters()).emails_sorted_in_period).toBe(1);
  });

  it("counts a retry that finally succeeds after a failure", async () => {
    await commit(decision({ status: "failed", error: "timed out" }));
    expect((await counters()).emails_sorted_in_period).toBe(0);

    const retry = await commit(decision({ status: "applied" }));
    expect(retry.counted).toBe(true);
    expect((await counters()).emails_sorted_in_period).toBe(1);

    // And not again on the sweep that follows.
    expect((await commit(decision({ status: "applied" }))).counted).toBe(false);
    expect((await counters()).emails_sorted_in_period).toBe(1);
  });

  it("keeps the same message id in two mailboxes apart", async () => {
    // Provider ids are only unique within a mailbox; two people can hold the
    // same id, and one must not settle the other's message.
    await commit(decision());
    const other = await commit(
      decision({ org_id: OTHER_ORG, mailbox_id: OTHER_MAILBOX, provider_message_id: "msg-1" }),
    );
    expect(other.counted).toBe(true);
    expect((await counters()).emails_sorted_in_period).toBe(1);
    expect((await counters(OTHER_ORG)).emails_sorted_in_period).toBe(1);
  });

  it("follows a message whose id changed when it moved", async () => {
    // Outlook and IMAP mint a new id on a move, so the decision is recorded
    // against the new one. The old id is a different message as far as this
    // is concerned, which is why the sorter filters settled ids first.
    await commit(decision({ provider_message_id: "before-move" }));
    const moved = await commit(decision({ provider_message_id: "after-move" }));
    expect(moved.counted).toBe(true);
    expect((await counters()).emails_sorted_in_period).toBe(2);
  });
});

describe("holding a unit before mail moves", () => {
  it("admits up to the limit and no further", async () => {
    await db.query("update public.billing set emails_sorted_in_period = 2999 where org_id = $1", [ORG]);
    expect(await reserve(3000)).toBe(true);
    expect(await reserve(3000)).toBe(false);
  });

  it("counts a reservation against the limit, so the last unit is spent once", async () => {
    await db.query("update public.billing set emails_sorted_in_period = 2998 where org_id = $1", [ORG]);
    // Two workers reach the last two units at the same moment.
    expect(await reserve(3000)).toBe(true);
    expect(await reserve(3000)).toBe(true);
    expect(await reserve(3000)).toBe(false);
    expect((await counters()).reserved_units).toBe(2);
  });

  it("turns a hold into a count when the decision lands", async () => {
    await reserve(3000);
    expect((await counters()).reserved_units).toBe(1);

    await commit(decision());
    expect(await counters()).toMatchObject({
      emails_sorted_in_period: 1,
      emails_sorted_lifetime: 1,
      // The hold is consumed, not left behind to block the allowance.
      reserved_units: 0,
    });
  });

  it("gives the unit back when the decision never happens", async () => {
    await reserve(3000);
    await db.query("select public.release_sorting_unit($1)", [ORG]);
    expect((await counters()).reserved_units).toBe(0);
    expect((await counters()).emails_sorted_in_period).toBe(0);
  });

  it("never lets a release push the count below zero", async () => {
    await db.query("select public.release_sorting_unit($1)", [ORG]);
    expect((await counters()).reserved_units).toBe(0);
  });

  it("admits without limit on an uncapped plan", async () => {
    expect(await reserve(null)).toBe(true);
    expect(await reserve(null)).toBe(true);
  });

  it("measures the free trial against the lifetime count, which never refills", async () => {
    await db.query(
      "update public.billing set emails_sorted_lifetime = 100, emails_sorted_in_period = 0 where org_id = $1",
      [ORG],
    );
    // A new month resets the period counter but must not reopen the trial.
    expect(await reserve(100, true)).toBe(false);
    expect(await reserve(100, false)).toBe(true);
  });
});

describe("the daily spend ceiling", () => {
  const reserveSpend = async (micros: number, orgCap: number | null, globalCap: number | null, org = ORG) => {
    const { rows } = await db.query<{ reserve_ai_spend: string }>(
      "select public.reserve_ai_spend($1, $2, $3, $4)",
      [org, micros, orgCap, globalCap],
    );
    return rows[0]!.reserve_ai_spend;
  };

  it("admits up to the org's ceiling and then refuses", async () => {
    expect(await reserveSpend(600_000, 1_000_000, null)).toBe("ok");
    expect(await reserveSpend(600_000, 1_000_000, null)).toBe("org_limit");
  });

  it("counts holds, so concurrent calls cannot all slip under the ceiling", async () => {
    // Three calls arrive together, each costing half the ceiling.
    expect(await reserveSpend(500_000, 1_000_000, null)).toBe("ok");
    expect(await reserveSpend(500_000, 1_000_000, null)).toBe("ok");
    expect(await reserveSpend(500_000, 1_000_000, null)).toBe("org_limit");
  });

  it("refuses on the global ceiling without eating the org's allowance", async () => {
    expect(await reserveSpend(900_000, null, 1_000_000, ORG)).toBe("ok");
    expect(await reserveSpend(900_000, null, 1_000_000, OTHER_ORG)).toBe("global_limit");

    // The refused org's own hold was given back, so it is not left poorer for
    // a ceiling it did not hit.
    const { rows } = await db.query<{ reserved_micros: number }>(
      "select reserved_micros from public.ai_spend_daily where org_id = $1",
      [OTHER_ORG],
    );
    expect(Number(rows[0]!.reserved_micros)).toBe(0);
  });

  it("replaces the estimate with what the call actually cost", async () => {
    await reserveSpend(1_000, 1_000_000, 1_000_000);
    await db.query("select public.settle_ai_spend($1, $2, $3)", [ORG, 1_000, 640]);

    const { rows } = await db.query<{ reserved_micros: number; spent_micros: number }>(
      "select reserved_micros, spent_micros from public.ai_spend_daily where org_id = $1",
      [ORG],
    );
    expect(Number(rows[0]!.reserved_micros)).toBe(0);
    expect(Number(rows[0]!.spent_micros)).toBe(640);
  });
});

describe("stripe redeliveries", () => {
  it("claims an event once, however many times Stripe sends it", async () => {
    const claim = async () => {
      const { rows } = await db.query<{ claim_stripe_event: boolean }>(
        "select public.claim_stripe_event($1, $2)",
        ["evt_1", "invoice.paid"],
      );
      return rows[0]!.claim_stripe_event;
    };
    expect(await claim()).toBe(true);
    expect(await claim()).toBe(false);
    expect(await claim()).toBe(false);
  });
});
