import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The grant endpoint sets a paid plan on any workspace by email. It answers
 * 404 rather than 403 to anyone who is not an operator: a 403 would confirm
 * the route exists, and there is no reason to tell a stranger that.
 */

let email = "operator@mailsort.test";
let signedIn = true;
let verified = true;
const grantPlan = vi.fn(async () => ({ email: "friend@example.com", orgName: "Friend", plan: "pro" as const }));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => (signedIn ? { id: "u", email } : null),
}));

vi.mock("@/lib/signup/gate", () => ({
  isVerified: async () => verified,
}));

vi.mock("@/lib/email/send", () => ({
  isAdminAddress: (address: string) => address === "operator@mailsort.test",
}));

vi.mock("@/lib/billing/grant", () => ({
  GRANTABLE: ["free", "pro", "creator", "team"],
  grantPlan,
}));

const { POST } = await import("@/app/api/admin/grant/route");

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://getmailsort.com/api/admin/grant", {
      method: "POST",
      headers: { "Content-Type": "application/json", "sec-fetch-site": "same-origin", ...headers },
      body: JSON.stringify(body),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any,
  );
}

beforeEach(() => {
  grantPlan.mockClear();
  email = "operator@mailsort.test";
  signedIn = true;
  verified = true;
});

describe("the grant endpoint", () => {
  it("lets an operator grant a plan", async () => {
    const response = await post({ email: "friend@example.com", plan: "pro" });
    expect(response.status).toBe(200);
    expect(grantPlan).toHaveBeenCalledOnce();
  });

  it("hides itself from a signed-in stranger", async () => {
    email = "someone@example.com";
    const response = await post({ email: "friend@example.com", plan: "team" });
    expect(response.status).toBe(404);
    expect(grantPlan).not.toHaveBeenCalled();
  });

  it("hides itself from nobody at all", async () => {
    signedIn = false;
    const response = await post({ email: "friend@example.com", plan: "team" });
    expect(response.status).toBe(404);
    expect(grantPlan).not.toHaveBeenCalled();
  });

  it("hides itself from an operator address that has not proved it owns the inbox", async () => {
    verified = false;
    const response = await post({ email: "friend@example.com", plan: "pro" });
    expect(response.status).toBe(404);
    expect(grantPlan).not.toHaveBeenCalled();
  });

  it("refuses a forged cross-site write", async () => {
    const response = await post(
      { email: "friend@example.com", plan: "team" },
      { "sec-fetch-site": "cross-site" },
    );
    expect(response.status).toBe(403);
    expect(grantPlan).not.toHaveBeenCalled();
  });

  it("will not grant enterprise", async () => {
    const response = await post({ email: "friend@example.com", plan: "enterprise" });
    expect(response.status).toBe(400);
    expect(grantPlan).not.toHaveBeenCalled();
  });
});
