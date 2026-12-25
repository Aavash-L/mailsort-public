import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Picking a plan you already pay for must move the subscription, never start a
 * second one. Checkout creates a new subscription every time, so an existing
 * subscriber who clicked another plan would have ended up with two live
 * subscriptions on one customer and two charges a month.
 *
 * Which flow it is gets decided on the server, because the billing row is the
 * only thing that knows whether this org already pays us.
 */

let subscriptionId: string | null = null;

const createCheckoutSession = vi.fn(async () => ({ url: "https://checkout.test" }));
const changeSubscriptionPlan = vi.fn(async () => ({ plan: "creator" as const }));

vi.mock("@/lib/billing/stripe", () => ({
  isBillingConfigured: () => true,
  billingFor: async () => ({ stripe_subscription_id: subscriptionId }),
  createCheckoutSession,
  changeSubscriptionPlan,
}));

vi.mock("@/lib/orgs/guard", () => ({
  authorizeOrg: async () => ({
    user: { id: "u", email: "owner@test.local" },
    role: "owner",
  }),
}));

const { POST } = await import("@/app/api/billing/checkout/route");

const ORG = "00000000-0000-4000-8000-000000000001";

function choose(plan: string) {
  return POST(
    new Request("https://app.test.local/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId: ORG, plan, interval: "monthly" }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any,
  );
}

beforeEach(() => {
  createCheckoutSession.mockClear();
  changeSubscriptionPlan.mockClear();
});

describe("choosing a plan", () => {
  it("sends a first-time buyer to checkout", async () => {
    subscriptionId = null;

    const body = await (await choose("pro")).json();

    expect(body.url).toBe("https://checkout.test");
    expect(createCheckoutSession).toHaveBeenCalledOnce();
    expect(changeSubscriptionPlan).not.toHaveBeenCalled();
  });

  it("moves an existing subscription instead of opening a second checkout", async () => {
    subscriptionId = "sub_live";

    const body = await (await choose("creator")).json();

    expect(body).toMatchObject({ changed: true, plan: "creator" });
    expect(changeSubscriptionPlan).toHaveBeenCalledOnce();
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it("downgrades by the same route as an upgrade", async () => {
    subscriptionId = "sub_live";

    await choose("pro");

    expect(changeSubscriptionPlan).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: ORG, plan: "pro" }),
    );
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
});
