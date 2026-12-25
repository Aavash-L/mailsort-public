import { describe, expect, it, beforeEach, vi } from "vitest";
import type { BillingPlan } from "@/lib/db/types";

/**
 * Sorting is self-limiting — it needs mail to arrive. Talking to the model is
 * not: nothing stopped a signed-in account calling the rule editor in a loop,
 * at about half a cent a call.
 */

let plan: BillingPlan = "free";
let inPeriod = 0;
let lifetime = 0;
let burst = { allowed: true, used: 1, resets_at: new Date(Date.now() + 42_000).toISOString() };
const increments: number[] = [];

vi.mock("@/lib/billing/stripe", () => ({
  currentBilling: async () => ({
    plan,
    ai_requests_in_period: inPeriod,
    ai_requests_lifetime: lifetime,
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (fn: string, args: Record<string, number>) => {
      if (fn === "consume_rate_limit") return { data: [burst], error: null };
      increments.push(args.p_delta ?? 1);
      return { data: null, error: null };
    },
  }),
}));

const { consumeAiRequest, budgetRefusal, BURST_LIMIT } = await import(
  "@/lib/billing/ai-budget"
);

const ask = () => consumeAiRequest({ orgId: "o", userId: "u" });

beforeEach(() => {
  plan = "free";
  inPeriod = 0;
  lifetime = 0;
  burst = { allowed: true, used: 1, resets_at: new Date(Date.now() + 42_000).toISOString() };
  increments.length = 0;
});

describe("the free allowance", () => {
  it("is a lifetime total, like the email one", async () => {
    lifetime = 10;
    const verdict = await ask();
    expect(verdict.allowed).toBe(true);
    expect(verdict.quota).toMatchObject({ kind: "lifetime", limit: 75, used: 10 });
  });

  it("stops at the limit and says upgrading is the way out", async () => {
    lifetime = 75;
    const verdict = await ask();
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/upgrade/i);
    // Nothing was spent, so nothing should have been counted.
    expect(increments).toEqual([]);
  });

  /** Refusing has to cost the caller its request, or retrying is free. */
  it("counts the request that was allowed", async () => {
    await ask();
    expect(increments).toEqual([1]);
  });
});

describe("a paid allowance", () => {
  it("refills monthly rather than never", async () => {
    plan = "pro";
    inPeriod = 12;
    lifetime = 9_000;
    const verdict = await ask();
    expect(verdict.allowed).toBe(true);
    // The lifetime figure is irrelevant on a paid plan; only the period counts.
    expect(verdict.quota).toMatchObject({ kind: "monthly", limit: 300, used: 12 });
  });

  it("points at the rollover, not at upgrading", async () => {
    plan = "pro";
    inPeriod = 300;
    const verdict = await ask();
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/month/i);
    expect(verdict.reason).not.toMatch(/upgrade/i);
  });

  it("does not limit enterprise", async () => {
    plan = "enterprise";
    inPeriod = 100_000;
    await expect(ask()).resolves.toMatchObject({ allowed: true });
  });
});

describe("the burst limit", () => {
  it("catches a loop before the allowance would", async () => {
    burst = { allowed: false, used: BURST_LIMIT + 1, resets_at: new Date(Date.now() + 42_000).toISOString() };
    const verdict = await ask();

    expect(verdict.allowed).toBe(false);
    expect(verdict.retryAfterSeconds).toBeGreaterThan(0);
    expect(verdict.reason).toMatch(/try again/i);
    // Being told to wait must not spend the monthly allowance.
    expect(increments).toEqual([]);
  });

  it("answers 429 with Retry-After, and an exhausted plan with 402", async () => {
    burst = { allowed: false, used: 99, resets_at: new Date(Date.now() + 30_000).toISOString() };
    const slowDown = budgetRefusal(await ask());
    expect(slowDown.status).toBe(429);
    expect(Number(slowDown.headers.get("Retry-After"))).toBeGreaterThan(0);

    burst = { allowed: true, used: 1, resets_at: new Date().toISOString() };
    lifetime = 75;
    const outOfBudget = budgetRefusal(await ask());
    expect(outOfBudget.status).toBe(402);
    expect(outOfBudget.headers.get("Retry-After")).toBeNull();
  });

  /**
   * The allowance is checked first on purpose. Someone out of budget should
   * read "you are out", not "slow down" — the second is a lie that sends them
   * back to try again.
   */
  it("does not mask an exhausted allowance", async () => {
    lifetime = 75;
    burst = { allowed: false, used: 99, resets_at: new Date().toISOString() };
    const verdict = await ask();
    expect(verdict.retryAfterSeconds).toBeUndefined();
    expect(verdict.reason).toMatch(/upgrade/i);
  });
});
