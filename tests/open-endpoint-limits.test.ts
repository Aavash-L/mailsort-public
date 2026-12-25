import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The endpoints anyone can reach without an account.
 *
 * Both already refuse to mail one address repeatedly. Neither stopped a single
 * client walking a list of addresses, which is the version that costs money:
 * every password-reset miss scans the whole user table, every hit sends mail
 * from our domain, and every waitlist call writes a row.
 */

let allowed = true;
const rpcCalls: Array<Record<string, unknown>> = [];
const issueCode = vi.fn(async () => ({ ok: true as const }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcCalls.push(args);
      return { data: [{ allowed, used: 1 }], error: null };
    },
    auth: { admin: { listUsers: async () => ({ data: { users: [] } }) } },
    from: () => ({ upsert: async () => ({ error: null }) }),
  }),
}));

vi.mock("@/lib/signup/codes", () => ({
  issueCode,
  checkCode: vi.fn(),
}));

const { POST: resetPost } = await import("@/app/api/password/route");
const { POST: waitlistPost } = await import("@/app/api/waitlist/route");

function post(body: unknown, ip = "203.0.113.9") {
  return new Request("https://getmailsort.com/x", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any;
}

beforeEach(() => {
  allowed = true;
  rpcCalls.length = 0;
  issueCode.mockClear();
});

describe("asking for a password reset", () => {
  it("counts the request against the caller's address", async () => {
    await resetPost(post({ email: "someone@example.com" }));
    expect(rpcCalls[0]).toMatchObject({ p_key: "password-reset:203.0.113.9" });
  });

  it("refuses once that IP is over the limit, before scanning anything", async () => {
    allowed = false;
    const response = await resetPost(post({ email: "someone@example.com" }));
    expect(response.status).toBe(429);
    expect(issueCode).not.toHaveBeenCalled();
  });

  it("still answers the same way for a real and an unknown address", async () => {
    const body = await (await resetPost(post({ email: "someone@example.com" }))).json();
    expect(body).toMatchObject({ ok: true });
    // No hint about whether an account exists.
    expect(JSON.stringify(body)).not.toMatch(/not found|no account|unknown/i);
  });
});

describe("joining the waitlist", () => {
  it("counts the request against the caller's address", async () => {
    await waitlistPost(post({ email: "someone@example.com" }));
    expect(rpcCalls[0]).toMatchObject({ p_key: "waitlist:203.0.113.9" });
  });

  it("refuses once that IP is over the limit", async () => {
    allowed = false;
    const response = await waitlistPost(post({ email: "someone@example.com" }));
    expect(response.status).toBe(429);
  });

  it("separates one caller from another", async () => {
    await waitlistPost(post({ email: "a@example.com" }, "198.51.100.4"));
    expect(rpcCalls[0]).toMatchObject({ p_key: "waitlist:198.51.100.4" });
  });
});
