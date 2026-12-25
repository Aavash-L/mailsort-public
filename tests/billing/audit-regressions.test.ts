import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The seven findings from the 16 September audit, each stated as the
 * behaviour that should hold. The audit's own fixtures asserted what the code
 * *did*; these assert what it must do.
 */

const state = vi.hoisted(() => ({
  billing: {} as Record<string, unknown>,
  members: 1,
  invitations: 0,
  updateError: null as null | { message: string },
  subscription: {} as Record<string, unknown>,
  updates: [] as Record<string, unknown>[],
  stripeUpdates: [] as Record<string, unknown>[],
}));

vi.mock("stripe", () => ({
  default: class Stripe {
    static createFetchHttpClient() {
      return {};
    }
    subscriptions = {
      retrieve: async () => state.subscription,
      update: async (_id: string, args: Record<string, unknown>) => {
        state.stripeUpdates.push(args);
        return state.subscription;
      },
    };
  },
}));

vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => {}) }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      let pending: Record<string, unknown> | undefined;
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        neq: () => b,
        update: (value: Record<string, unknown>) => {
          pending = value;
          state.updates.push(value);
          return b;
        },
        maybeSingle: async () => ({ data: state.billing, error: null }),
        then: (resolve: (value: unknown) => void) => {
          if (pending && !state.updateError) Object.assign(state.billing, pending);
          resolve({
            data: null,
            error: state.updateError,
            count: table === "memberships" ? state.members : state.invitations,
          });
        },
      };
      return b;
    },
    rpc: async () => ({ data: [{ allowed: true }], error: null }),
  }),
}));

const { changeSubscriptionPlan, syncSubscription } = await import("@/lib/billing/stripe");
const { canAddMember } = await import("@/lib/billing/limits");
const { consumeAiRequest, aiBudgetFor } = await import("@/lib/billing/ai-budget");

beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_offline";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_offline";
  process.env.STRIPE_PRICE_PRO = "price_pro";
  process.env.STRIPE_PRICE_TEAM = "price_team";
  state.billing = {
    plan: "team",
    seats: 1,
    status: "active",
    usage_period_start: new Date().toISOString(),
    ai_requests_in_period: 0,
    ai_requests_lifetime: 0,
    stripe_subscription_id: "sub_offline",
  };
  state.members = 1;
  state.invitations = 0;
  state.updateError = null;
  state.updates = [];
  state.stripeUpdates = [];
  state.subscription = {
    id: "sub_offline",
    status: "active",
    metadata: { org_id: "org_offline", plan: "team" },
    customer: "cus_offline",
    items: { data: [{ id: "item_offline", price: { id: "price_team" }, quantity: 1 }] },
  };
});

describe("seats are what was paid for", () => {
  it("refuses a second person when only one seat is paid", async () => {
    // One paid seat, one member already. The plan ceiling is 100, but the
    // ceiling is what may be bought, not what has been.
    expect(await canAddMember("org_offline")).toMatchObject({ allowed: false });
  });

  it("allows it once the seats are there", async () => {
    state.billing.seats = 5;
    expect(await canAddMember("org_offline")).toMatchObject({ allowed: true });
  });

  it("counts pending invitations against the seats", async () => {
    state.billing.seats = 2;
    state.invitations = 1;
    expect(await canAddMember("org_offline")).toMatchObject({ allowed: false });
  });
});

describe("the AI allowance the Team card promises", () => {
  it("gives five seats five times the allowance", async () => {
    state.billing.seats = 5;
    state.billing.ai_requests_in_period = 300;

    // 300 per seat, monthly — the words on the pricing card.
    expect(await aiBudgetFor("org_offline")).toMatchObject({
      limit: 1500,
      exhausted: false,
    });
    expect(await consumeAiRequest({ orgId: "org_offline", userId: "u" })).toMatchObject({
      allowed: true,
    });
  });

  it("still stops at the seat-scaled total", async () => {
    state.billing.seats = 5;
    state.billing.ai_requests_in_period = 1500;
    expect(await consumeAiRequest({ orgId: "org_offline", userId: "u" })).toMatchObject({
      allowed: false,
      quota: { limit: 1500, exhausted: true },
    });
  });

  it("does not scale a plan that is not sold per seat", async () => {
    state.billing = { ...state.billing, plan: "pro", seats: 9 };
    expect(await aiBudgetFor("org_offline")).toMatchObject({ limit: 300 });
  });
});

describe("changing a plan", () => {
  it("refuses an ended subscription instead of reporting success", async () => {
    state.subscription.status = "canceled";

    const result = await changeSubscriptionPlan({ orgId: "org_offline", plan: "pro" });

    // Saying "you are on Pro" while nothing was charged is the worst answer.
    expect(result).toMatchObject({ error: expect.stringContaining("ended") });
    expect(state.stripeUpdates).toEqual([]);
  });

  it("changes seat count even when the price is the same", async () => {
    const result = await changeSubscriptionPlan({
      orgId: "org_offline",
      plan: "team",
      seats: 5,
    });

    expect(result).toMatchObject({ plan: "team" });
    expect(state.stripeUpdates).toHaveLength(1);
    expect(state.stripeUpdates[0]!.items).toMatchObject([{ quantity: 5 }]);
  });

  it("is still a no-op when price and seats both already match", async () => {
    await changeSubscriptionPlan({ orgId: "org_offline", plan: "team", seats: 1 });
    expect(state.stripeUpdates).toEqual([]);
  });
});

describe("applying what Stripe says", () => {
  it("does not let a stale active snapshot resurrect a cancelled plan", async () => {
    // Stripe redelivers, and redelivery is not ordered.
    await syncSubscription({ ...state.subscription, status: "canceled" } as never);
    expect(state.billing.plan).toBe("free");

    await syncSubscription(state.subscription as never);

    // No further event is coming to correct this, so it must not happen.
    expect(state.billing.plan).toBe("free");
    expect(state.billing.status).toBe("canceled");
  });

  it("throws when the database write fails, so Stripe retries", async () => {
    state.updateError = { message: "simulated database failure" };

    // Answering 200 here acknowledges a payment that was never recorded.
    await expect(syncSubscription(state.subscription as never)).rejects.toThrow(
      /could not record subscription/,
    );
  });
});
