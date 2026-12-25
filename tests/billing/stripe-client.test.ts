import { describe, expect, it, vi } from "vitest";

/**
 * The Worker bundles stripe's `node` build, whose default HTTP client drives
 * node:https with a custom Agent and waits for a `socket`/`secureConnect`
 * event before writing the body. workerd's shim never emits it, so the request
 * is never sent and the promise never settles — checkout hung forever and the
 * button in the browser just greyed out. Nothing logged, nothing threw.
 *
 * Measured in workerd: the node client timed out, the fetch client answered in
 * 375ms. This test exists so nobody removes the override and finds out the
 * same way.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({}) }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));

process.env.STRIPE_SECRET_KEY = "sk_test_clientprobe";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_clientprobe";

const { stripe } = await import("@/lib/billing/stripe");

describe("the Stripe client", () => {
  it("talks over fetch, not node:https", () => {
    expect(stripe().getApiField("httpClient").getClientName()).toBe("fetch");
  });
});
