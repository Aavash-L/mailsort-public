import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNATURE_HEADER, verifySignature } from "@/lib/internal/signature";

/**
 * POST /api/mailbox/imap/connect. The password crosses this route exactly
 * once, to the poller; these tests hold it to never coming back out — not in
 * a response, not in a log line, not in an audit row.
 */

const SECRET = "c".repeat(40);
const USER = { id: "44444444-4444-4444-8444-444444444444", email: "me@example.com" };
const ORG = { org: { id: "55555555-5555-4555-8555-555555555555" }, role: "owner" };
const PASSWORD = "abcdwxyzabcdwxyz";

const state = {
  verified: true,
  rateLimited: false,
  planAllows: true,
  pollerAnswer: { ok: true } as Record<string, unknown>,
  mailboxes: new Map<string, Record<string, unknown>>(),
  audits: [] as unknown[],
  pollerCalls: [] as Array<{ path: string; body: Record<string, unknown>; signed: boolean }>,
};

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => USER,
  getOrgContext: async () => ORG,
}));
vi.mock("@/lib/signup/gate", () => ({ isVerified: async () => state.verified }));
vi.mock("@/lib/billing/limits", () => ({
  canConnectMailbox: async () => ({ allowed: state.planAllows, reason: "Your plan includes one mailbox." }),
}));
vi.mock("@/lib/audit", () => ({ recordAudit: async (entry: unknown) => void state.audits.push(entry) }));
vi.mock("@/lib/rate-limit", () => ({ overIpLimit: async () => false }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async () => ({ data: [{ allowed: !state.rateLimited }] }),
    from: () => {
      const filters: Record<string, unknown> = {};
      let op: "select" | "insert" | "update" | "delete" = "select";
      let values: Record<string, unknown> = {};
      const find = () =>
        [...state.mailboxes.values()].find((row) => Object.entries(filters).every(([k, v]) => row[k] === v)) ?? null;
      const builder = {
        select: () => builder,
        insert: (v: Record<string, unknown>) => {
          op = "insert";
          values = v;
          return builder;
        },
        update: (v: Record<string, unknown>) => {
          op = "update";
          values = v;
          return builder;
        },
        delete: () => {
          op = "delete";
          return builder;
        },
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          if (op === "delete") {
            state.mailboxes.delete(String(v));
            return Promise.resolve({ error: null });
          }
          return builder;
        },
        maybeSingle: async () => ({ data: find(), error: null }),
        single: async () => {
          if (op === "insert") {
            const row = { id: "66666666-6666-4666-8666-666666666666", onboarding_state: "pending", ...values };
            state.mailboxes.set(row.id, row);
            return { data: row, error: null };
          }
          const row = find();
          if (row && op === "update") Object.assign(row, values);
          return { data: row, error: null };
        },
      };
      return builder;
    },
  }),
}));

const { POST } = await import("@/app/api/mailbox/imap/connect/route");

function request(body: unknown) {
  return new Request("https://app.test.local/api/mailbox/imap/connect", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

const logged: string[] = [];

beforeEach(() => {
  process.env.IMAP_SERVICE_URL = "https://imap-poller.test";
  process.env.IMAP_SERVICE_SECRET = SECRET;
  Object.assign(state, { verified: true, rateLimited: false, planAllows: true, pollerAnswer: { ok: true } });
  state.mailboxes.clear();
  state.audits.length = 0;
  state.pollerCalls.length = 0;
  logged.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args.map(String).join(" ")));
  vi.spyOn(console, "log").mockImplementation((...args) => void logged.push(args.map(String).join(" ")));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = String(init.body);
    state.pollerCalls.push({
      path: new URL(url).pathname,
      body: JSON.parse(body),
      signed: await verifySignature({
        secret: SECRET,
        direction: "app-to-poller",
        body,
        header: (init.headers as Record<string, string>)[SIGNATURE_HEADER],
      }),
    });
    return new Response(JSON.stringify(state.pollerAnswer), { status: 200 });
  });
});

const valid = { preset: "yahoo", email: "Me@Yahoo.com", password: "abcd wxyz abcd wxyz" };

describe("connecting a Yahoo mailbox", () => {
  it("checks the password with the poller, then starts onboarding", async () => {
    const response = await POST(request(valid));
    const json = await response.json();
    expect(response.status).toBe(200);
    expect(json.next).toMatch(/^\/app\/onboarding\//);

    expect(state.pollerCalls).toHaveLength(1);
    expect(state.pollerCalls[0]).toMatchObject({
      path: "/v1/connect",
      signed: true,
      // Spaces as Yahoo displays them are removed; the address is normalised.
      body: { preset: "yahoo", email: "me@yahoo.com", password: PASSWORD },
    });
    const [mailbox] = state.mailboxes.values();
    expect(mailbox).toMatchObject({ provider: "imap", status: "active", provider_account_id: "yahoo:me@yahoo.com" });
    expect(mailbox!.sort_enabled).toBeUndefined();
  });

  it("removes the half-made mailbox and explains when Yahoo refuses the password", async () => {
    state.pollerAnswer = { ok: false, reason: "wrong_password", message: "Yahoo didn't accept that app password." };
    const response = await POST(request(valid));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "wrong_password" });
    expect(state.mailboxes.size).toBe(0);
  });

  it("never echoes the password: not in responses, logs or the audit trail", async () => {
    for (const answer of [{ ok: true }, { ok: false, reason: "account_locked", message: "Locked." }]) {
      state.mailboxes.clear();
      state.pollerAnswer = answer;
      const text = await (await POST(request(valid))).text();
      expect(text).not.toContain(PASSWORD);
    }
    expect(JSON.stringify(state.audits)).not.toContain(PASSWORD);
    expect(logged.join("\n")).not.toContain(PASSWORD);
  });

  it("requires a confirmed email", async () => {
    state.verified = false;
    expect((await POST(request(valid))).status).toBe(403);
    expect(state.pollerCalls).toHaveLength(0);
  });

  it("stops after ten attempts an hour, before contacting Yahoo", async () => {
    state.rateLimited = true;
    const response = await POST(request(valid));
    expect(response.status).toBe(429);
    expect(state.pollerCalls).toHaveLength(0);
  });

  it("refuses an address the preset's server will not accept", async () => {
    const response = await POST(request({ ...valid, email: "me@gmail.com" }));
    expect(await response.json()).toMatchObject({ code: "wrong_domain" });
    expect(state.pollerCalls).toHaveLength(0);
  });

  it("respects the plan's mailbox limit", async () => {
    state.planAllows = false;
    const response = await POST(request(valid));
    expect(response.status).toBe(402);
    expect(state.pollerCalls).toHaveLength(0);
  });

  it("refuses a preset that is not switched on", async () => {
    const response = await POST(request({ ...valid, preset: "aol", email: "me@aol.com" }));
    expect(await response.json()).toMatchObject({ code: "unknown_preset" });
  });
});
