import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * What a subscription's state entitles somebody to, and what must survive a
 * webhook arriving twice or out of order.
 *
 * The rule these all serve: usage is the customer's, and an event from
 * Stripe must never quietly hand back an allowance they have spent or take
 * away one they have paid for.
 */

const state = vi.hoisted(() => ({
  billing: {} as Record<string, unknown>,
  updates: [] as Record<string, unknown>[],
}));

vi.mock("stripe", () => ({
  default: class Stripe {
    static createFetchHttpClient() {
      return {};
    }
  },
}));

vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => {}) }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => {
      let pending: Record<string, unknown> | undefined;
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        update: (value: Record<string, unknown>) => {
          pending = value;
          state.updates.push(value);
          return b;
        },
        maybeSingle: async () => ({ data: state.billing, error: null }),
        then: (resolve: (value: unknown) => void) => {
          if (pending) Object.assign(state.billing, pending);
          resolve({ data: null, error: null });
        },
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

const { syncSubscription, quotaForOrg } = await import("@/lib/billing/stripe");

const PERIOD_START = "2026-09-09T00:00:00.000Z";
const PERIOD_END = "2026-10-09T00:00:00.000Z";

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    cancel_at_period_end: false,
    metadata: { org_id: "org-1", plan: "pro" },
    items: {
      data: [
        {
          id: "si_1",
          quantity: 1,
          price: { id: process.env.STRIPE_PRICE_PRO },
          current_period_start: Date.parse(PERIOD_START) / 1000,
          current_period_end: Date.parse(PERIOD_END) / 1000,
        },
      ],
    },
    ...overrides,
  } as never;
}

beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_offline";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  process.env.STRIPE_PRICE_PRO = "price_pro";
  process.env.STRIPE_PRICE_CREATOR = "price_creator";
  process.env.STRIPE_PRICE_TEAM = "price_team";
  state.updates.length = 0;
  state.billing = {
    org_id: "org-1",
    plan: "free",
    status: "active",
    seats: 1,
    emails_sorted_in_period: 0,
    emails_sorted_lifetime: 0,
    usage_period_start: PERIOD_START,
    usage_period_end: PERIOD_END,
    current_period_start: PERIOD_START,
    current_period_end: PERIOD_END,
    reserved_units: 0,
  };
});

describe("what each subscription state entitles", () => {
  it("gives the plan while active", async () => {
    await syncSubscription(subscription());
    expect(state.billing.plan).toBe("pro");
  });

  it("keeps the plan through a failed payment, while Stripe retries", async () => {
    await syncSubscription(subscription({ status: "past_due" }));
    // A card that failed on Monday is usually fixed by Wednesday. Pausing
    // somebody's mail over a retryable payment is the wrong trade.
    expect(state.billing.plan).toBe("pro");
    expect(state.billing.status).toBe("past_due");
  });

  it("takes the plan away once Stripe gives up", async () => {
    for (const status of ["unpaid", "canceled", "incomplete_expired"]) {
      state.billing.plan = "pro";
      state.billing.status = "active";
      await syncSubscription(subscription({ status }));
      expect(state.billing.plan, status).toBe("free");
    }
  });

  it("keeps the plan until the period ends when cancellation is scheduled", async () => {
    await syncSubscription(subscription({ cancel_at_period_end: true }));
    expect(state.billing.plan).toBe("pro");
    expect(state.billing.cancel_at_period_end).toBe(true);
  });
});

describe("a change of plan mid-period", () => {
  it("raises the allowance at once without erasing what has been used", async () => {
    state.billing.plan = "pro";
    state.billing.emails_sorted_in_period = 2_400;

    await syncSubscription(
      subscription({
        metadata: { org_id: "org-1", plan: "creator" },
        items: {
          data: [
            {
              id: "si_1",
              quantity: 1,
              price: { id: "price_creator" },
              // The billing cycle does not move on an upgrade.
              current_period_start: Date.parse(PERIOD_START) / 1000,
              current_period_end: Date.parse(PERIOD_END) / 1000,
            },
          ],
        },
      }),
    );

    expect(state.billing.plan).toBe("creator");
    expect(state.billing.emails_sorted_in_period).toBe(2_400);
    const quota = await quotaForOrg("org-1");
    expect(quota.limit).toBe(8_000);
    expect(quota.remaining).toBe(5_600);
    expect(quota.exhausted).toBe(false);
  });

  it("pools the allowance across seats when a seat is added", async () => {
    await syncSubscription(
      subscription({
        metadata: { org_id: "org-1", plan: "team" },
        items: {
          data: [
            {
              id: "si_1",
              quantity: 4,
              price: { id: "price_team" },
              current_period_start: Date.parse(PERIOD_START) / 1000,
              current_period_end: Date.parse(PERIOD_END) / 1000,
            },
          ],
        },
      }),
    );

    expect(state.billing.seats).toBe(4);
    expect((await quotaForOrg("org-1")).limit).toBe(20_000);
  });

  it("leaves usage alone when a downgrade lands, even if it is now over", async () => {
    state.billing.plan = "creator";
    state.billing.emails_sorted_in_period = 5_000;

    await syncSubscription(subscription({ metadata: { org_id: "org-1", plan: "pro" } }));

    expect(state.billing.emails_sorted_in_period).toBe(5_000);
    const quota = await quotaForOrg("org-1");
    // Over the new limit reads as spent, never as a negative allowance.
    expect(quota).toMatchObject({ limit: 3_000, remaining: 0, exhausted: true });
  });
});

describe("webhooks arriving twice or out of order", () => {
  it("ignores a stale active snapshot after a cancellation", async () => {
    await syncSubscription(subscription({ status: "canceled" }));
    expect(state.billing.plan).toBe("free");

    // Stripe redelivers the older "active" snapshot; nothing is coming after
    // it to correct a wrong answer here.
    await syncSubscription(subscription({ status: "active" }));
    expect(state.billing.plan).toBe("free");
  });

  it("is unchanged by the same event applied twice", async () => {
    await syncSubscription(subscription());
    const afterFirst = { ...state.billing };
    await syncSubscription(subscription());
    expect(state.billing).toEqual(afterFirst);
  });

  it("never lets a redelivery refill usage", async () => {
    state.billing.emails_sorted_in_period = 1_200;
    await syncSubscription(subscription());
    await syncSubscription(subscription());
    // Only the invoice.paid path refills, and the webhook route claims each
    // event id once; a subscription update must never touch the counter.
    expect(state.billing.emails_sorted_in_period).toBe(1_200);
  });
});

describe("the allowance window", () => {
  it("follows the subscription rather than the calendar", async () => {
    await syncSubscription(subscription());
    expect(state.billing.current_period_start).toBe(PERIOD_START);
    expect(state.billing.current_period_end).toBe(PERIOD_END);
  });
});
