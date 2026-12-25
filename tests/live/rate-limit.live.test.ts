import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * The rate limiter's whole job is to be right when requests arrive together.
 * A read-then-write would let two callers see the same count and write the
 * same count, and the limit would leak in the spender's favour — which is
 * exactly the case a single-threaded test never reaches.
 */
const LIVE = process.env.MAILSORT_LIVE === "1";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const key = `test:${Date.now()}`;

async function consume(k = key, limit = 5) {
  const { data, error } = await admin.rpc("consume_rate_limit", {
    p_key: k,
    p_window_seconds: 60,
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  return data![0]!;
}

describe.skipIf(!LIVE)("consume_rate_limit", () => {
  afterAll(async () => {
    await admin.rpc("sweep_rate_limits");
  });

  it("allows up to the limit and refuses past it", async () => {
    const results = [];
    for (let i = 0; i < 7; i++) results.push(await consume());

    expect(results.slice(0, 5).every((r) => r.allowed)).toBe(true);
    expect(results.slice(5).some((r) => r.allowed)).toBe(false);
    expect(results.map((r) => r.used)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  }, 60_000);

  /** The reason it is one statement rather than a read and a write. */
  it("counts every one of twenty simultaneous callers exactly once", async () => {
    const parallelKey = `${key}:parallel`;
    const results = await Promise.all(
      Array.from({ length: 20 }, () => consume(parallelKey, 5)),
    );

    // No number appears twice, and none is skipped.
    expect([...results.map((r) => r.used)].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  }, 60_000);

  /** A refused caller still counts, or it gets a free retry every time. */
  it("charges the requests it turns away", async () => {
    const chargeKey = `${key}:charge`;
    for (let i = 0; i < 3; i++) await consume(chargeKey, 1);
    const last = await consume(chargeKey, 1);
    expect(last.used).toBe(4);
    expect(last.allowed).toBe(false);
  }, 60_000);

  it("reports when the window resets", async () => {
    const result = await consume(`${key}:reset`, 5);
    const resets = new Date(result.resets_at).getTime();
    expect(resets).toBeGreaterThan(Date.now());
    expect(resets).toBeLessThanOrEqual(Date.now() + 60_000);
  }, 60_000);

  it("keeps separate keys separate", async () => {
    const a = await consume(`${key}:a`, 1);
    const b = await consume(`${key}:b`, 1);
    expect(a.used).toBe(1);
    expect(b.used).toBe(1);
  }, 60_000);
});

describe.skipIf(!LIVE)("the AI counters", () => {
  let orgId: string;
  let before = { period: 0, lifetime: 0 };

  beforeAll(async () => {
    // Whichever org happens to be first is not a stable choice — a leftover
    // fixture org has no billing row, and the test fails for a reason that
    // has nothing to do with counters. Pick one that actually bills.
    const { data: billing } = await admin
      .from("billing")
      .select("org_id,ai_requests_in_period,ai_requests_lifetime")
      .limit(1)
      .single();
    orgId = billing!.org_id;
    before = {
      period: billing!.ai_requests_in_period,
      lifetime: billing!.ai_requests_lifetime,
    };
  }, 60_000);

  afterAll(async () => {
    await admin
      .from("billing")
      .update({
        ai_requests_in_period: before.period,
        ai_requests_lifetime: before.lifetime,
      })
      .eq("org_id", orgId);
  }, 60_000);

  it("moves both counters, and loses none under concurrency", async () => {
    await Promise.all(
      Array.from({ length: 15 }, () =>
        admin.rpc("increment_ai_requests", { p_org_id: orgId }),
      ),
    );

    const { data } = await admin
      .from("billing")
      .select("ai_requests_in_period,ai_requests_lifetime")
      .eq("org_id", orgId)
      .single();

    expect(data!.ai_requests_in_period).toBe(before.period + 15);
    expect(data!.ai_requests_lifetime).toBe(before.lifetime + 15);
  }, 60_000);

  /** A failed model call is refunded, and must not go below zero. */
  it("refunds without going negative", async () => {
    await admin
      .from("billing")
      .update({ ai_requests_in_period: 0, ai_requests_lifetime: 0 })
      .eq("org_id", orgId);

    await admin.rpc("increment_ai_requests", { p_org_id: orgId, p_delta: -1 });

    const { data } = await admin
      .from("billing")
      .select("ai_requests_in_period,ai_requests_lifetime")
      .eq("org_id", orgId)
      .single();

    expect(data!.ai_requests_in_period).toBe(0);
    expect(data!.ai_requests_lifetime).toBe(0);
  }, 60_000);
});
