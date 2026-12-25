import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The signature check is the entire security model for this endpoint: anyone
 * can POST the URL. An unverified body must never reach a handler.
 */

const constructEvent = vi.fn();
const syncSubscription = vi.fn();

vi.mock("@/lib/billing/stripe", () => ({
  isBillingConfigured: () => true,
  webhookSecret: () => "whsec_test",
  stripe: () => ({
    webhooks: { constructEvent },
    subscriptions: { retrieve: vi.fn() },
  }),
  syncSubscription,
  resetUsage: vi.fn(),
  orgForCustomer: vi.fn(async () => null),
}));

const { POST } = await import("@/app/api/webhooks/stripe/route");

function request(body: string, signature?: string) {
  return new Request("https://app.test.local/api/webhooks/stripe", {
    method: "POST",
    headers: signature ? { "stripe-signature": signature } : {},
    body,
  });
}

beforeEach(() => {
  constructEvent.mockReset();
  syncSubscription.mockReset();
});

describe("Stripe webhook", () => {
  it("refuses an unsigned request without parsing it", async () => {
    const response = await POST(request("{}"));
    expect(response.status).toBe(400);
    expect(constructEvent).not.toHaveBeenCalled();
    expect(syncSubscription).not.toHaveBeenCalled();
  });

  it("refuses a forged signature", async () => {
    constructEvent.mockImplementation(() => {
      throw new Error("No signatures found matching the expected signature");
    });
    const response = await POST(request("{}", "t=1,v1=forged"));
    expect(response.status).toBe(400);
    expect(syncSubscription).not.toHaveBeenCalled();
  });

  it("verifies against the raw body, byte for byte", async () => {
    const body = JSON.stringify({ id: "evt_1", type: "ping" });
    constructEvent.mockReturnValue({ type: "ping", data: { object: {} } });

    await POST(request(body, "sig"));

    // Reserialising the payload would invalidate the signature.
    expect(constructEvent).toHaveBeenCalledWith(body, "sig", "whsec_test");
  });

  it("applies a subscription change", async () => {
    constructEvent.mockReturnValue({
      type: "customer.subscription.updated",
      data: { object: { id: "sub_1" } },
    });

    const response = await POST(request("{}", "sig"));
    expect(response.status).toBe(200);
    expect(syncSubscription).toHaveBeenCalledWith({ id: "sub_1" });
  });

  it("treats a cancellation as a subscription change like any other", async () => {
    constructEvent.mockReturnValue({
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_2" } },
    });
    await POST(request("{}", "sig"));
    expect(syncSubscription).toHaveBeenCalled();
  });

  it("acknowledges event types it does not handle", async () => {
    constructEvent.mockReturnValue({
      type: "invoice.upcoming",
      data: { object: {} },
    });
    const response = await POST(request("{}", "sig"));
    expect(response.status).toBe(200);
  });

  /** Dropping a change silently would leave someone paying for the wrong plan. */
  it("asks Stripe to retry when a handler fails", async () => {
    constructEvent.mockReturnValue({
      type: "customer.subscription.updated",
      data: { object: { id: "sub_3" } },
    });
    syncSubscription.mockRejectedValue(new Error("database down"));

    const response = await POST(request("{}", "sig"));
    expect(response.status).toBe(500);
  });
});
