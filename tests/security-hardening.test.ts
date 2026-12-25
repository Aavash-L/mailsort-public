import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The second security pass: account lockout, one answer for every failed
 * reset, sessions ended on a password change, and a signup form that no
 * longer says which addresses are registered.
 */

const read = (p: string) =>
  readFileSync(path.resolve(__dirname, "..", p), "utf8");

// --- shared fakes -----------------------------------------------------------

let lockCount = 0;
let burstAllowed = true;
let users: Array<{ id: string; email: string }> = [];
let signInOk = false;
let createUserError: string | null = null;
const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
const events: Array<Record<string, unknown>> = [];
const sent: Array<{ to: string; subject: string }> = [];
const checkCode = vi.fn();
const revokeAllSessions = vi.fn(async () => true);
const updateUserById = vi.fn(async () => ({ error: null }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === "rate_limit_used") return { data: lockCount, error: null };
      return { data: [{ allowed: burstAllowed, used: 1 }], error: null };
    },
    auth: {
      admin: {
        listUsers: async () => ({ data: { users } }),
        updateUserById,
        createUser: async () =>
          createUserError
            ? { data: { user: null }, error: { message: createUserError } }
            : { data: { user: { id: "new-user" } }, error: null },
      },
    },
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        events.push(row);
        return { error: null };
      },
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { verified_at: "x" } }) }),
      }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: {
      signInWithPassword: async () =>
        signInOk
          ? { data: { user: { id: "u1" } }, error: null }
          : { data: { user: null }, error: { message: "Invalid login credentials" } },
    },
  }),
}));

vi.mock("@/lib/signup/codes", () => ({
  issueCode: vi.fn(async () => ({ ok: true })),
  checkCode,
  SIGNUPS_PER_HOUR: 5,
}));
vi.mock("@/lib/auth/revoke-sessions", () => ({ revokeAllSessions }));
vi.mock("@/lib/email/send", () => ({
  sendEmail: vi.fn(async (m: { to: string; subject: string }) => {
    sent.push(m);
    return true;
  }),
}));
vi.mock("@/lib/signup/turnstile", () => ({ verifyTurnstile: async () => true }));

const { POST: signIn } = await import("@/app/api/signin/route");
const { PUT: resetPassword } = await import("@/app/api/password/route");
const { POST: signUp } = await import("@/app/api/signup/route");

function req(method: string, body: unknown, ip = "198.51.100.7") {
  return new Request("https://getmailsort.com/x", {
    method,
    headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any;
}

beforeEach(() => {
  lockCount = 0;
  burstAllowed = true;
  users = [];
  signInOk = false;
  createUserError = null;
  rpcCalls.length = 0;
  events.length = 0;
  sent.length = 0;
  checkCode.mockReset();
  revokeAllSessions.mockClear();
  updateUserById.mockClear();
});

// --- sign-in ----------------------------------------------------------------

describe("locking an account after repeated wrong passwords", () => {
  const creds = { email: "victim@example.com", password: "guess" };

  it("refuses a locked address without trying the password at all", async () => {
    lockCount = 10;
    signInOk = true; // Even the right password waits out the lock.
    const response = await signIn(req("POST", creds));
    expect(response.status).toBe(429);
    expect(events.map((e) => e.event)).toContain("signin.locked");
  });

  it("counts a failure against the address, from any IP", async () => {
    await signIn(req("POST", creds, "192.0.2.1"));
    const lock = rpcCalls.find(
      (c) => c.fn === "consume_rate_limit" && c.args.p_key === "signin-fail:victim@example.com",
    );
    expect(lock).toBeDefined();
    expect(events.map((e) => e.event)).toContain("signin.failure");
  });

  it("does not count a successful sign-in toward the lock", async () => {
    signInOk = true;
    const response = await signIn(req("POST", creds));
    expect(response.status).toBe(200);
    expect(rpcCalls.some((c) => String(c.args.p_key).startsWith("signin-fail:") && c.fn === "consume_rate_limit")).toBe(false);
    expect(events.map((e) => e.event)).toContain("signin.success");
  });

  it("never stores the address itself in the security log", async () => {
    await signIn(req("POST", creds));
    expect(JSON.stringify(events)).not.toContain("victim@example.com");
    expect(events[0]?.email_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

// --- password reset ---------------------------------------------------------

describe("spending a reset code", () => {
  const body = { email: "real@example.com", code: "123456", password: "a-new-long-password" };

  it("answers an unknown address exactly like every wrong-code case", async () => {
    const unknown = await (await resetPassword(req("PUT", body))).json();

    users = [{ id: "u1", email: "real@example.com" }];
    const answers = [];
    for (const reason of [
      "That code is not right.",
      "Too many wrong attempts. Ask for a new code.",
      "Ask for a new code — this one is no longer waiting.",
      "That code has expired. Ask for a new one.",
    ]) {
      checkCode.mockResolvedValueOnce({ ok: false, reason });
      answers.push(await (await resetPassword(req("PUT", body))).json());
    }

    for (const answer of answers) expect(answer).toEqual(unknown);
  });

  it("is limited per IP, before any account is looked up", async () => {
    burstAllowed = false;
    const response = await resetPassword(req("PUT", body));
    expect(response.status).toBe(429);
    expect(checkCode).not.toHaveBeenCalled();
  });

  it("signs the account out everywhere and tells the owner", async () => {
    users = [{ id: "u1", email: "real@example.com" }];
    checkCode.mockResolvedValueOnce({ ok: true });
    const response = await resetPassword(req("PUT", body));
    expect(response.status).toBe(200);
    expect(updateUserById).toHaveBeenCalledWith("u1", { password: body.password });
    expect(revokeAllSessions).toHaveBeenCalledWith("real@example.com", body.password);
    expect(sent.some((m) => m.to === "real@example.com" && /changed/.test(m.subject))).toBe(true);
    expect(events.map((e) => e.event)).toContain("password.changed");
  });
});

// --- signup -----------------------------------------------------------------

describe("signing up with an address that already has an account", () => {
  const body = { email: "taken@example.com", password: "long-enough-password" };

  it("does not say the address is taken", async () => {
    createUserError = "A user with this email address has already been registered";
    const response = await signUp(req("POST", body));
    const json = await response.json();
    expect(response.status).toBe(200);
    expect(JSON.stringify(json)).not.toMatch(/already has an account|taken|registered/i);
    expect(json.checkEmail).toBe(true);
  });

  it("tells the owner by email instead", async () => {
    createUserError = "User already registered";
    await signUp(req("POST", body));
    expect(sent.some((m) => m.to === "taken@example.com")).toBe(true);
  });

  it("does not pass a raw provider error through to the page", async () => {
    createUserError = "database error: relation auth.users constraint xyz";
    const json = await (await signUp(req("POST", body))).json();
    expect(json.error).not.toContain("database");
  });
});

// --- configuration ----------------------------------------------------------

describe("the admin page does not advertise itself", () => {
  it("answers anyone who is not an operator with a 404", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("notFound()");
    expect(page).not.toMatch(/redirect\("\/(app|sign-in)"\)/);
  });
});

describe("the session cookie", () => {
  it("is Secure in production and shared by every client", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { SESSION_COOKIE_OPTIONS } = await import("@/lib/supabase/cookie-options");
    expect(SESSION_COOKIE_OPTIONS.secure).toBe(true);
    expect(SESSION_COOKIE_OPTIONS.sameSite).toBe("lax");
    vi.unstubAllEnvs();

    for (const file of ["server.ts", "middleware.ts", "client.ts"]) {
      expect(read(`src/lib/supabase/${file}`)).toContain("SESSION_COOKIE_OPTIONS");
    }
  });
});

describe("the security events table", () => {
  const sql = read("supabase/migrations/0022_security_events.sql");

  it("is closed to the API roles", () => {
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/revoke all on public\.security_events from anon, authenticated/);
    expect(sql).toMatch(/revoke execute on function public\.rate_limit_used\(text, int\) from anon, authenticated/);
    expect(sql).toMatch(/revoke execute on function public\.sweep_rate_limits\(\) from anon, authenticated/);
  });

  it("stores a hash of the address, not the address", () => {
    expect(sql).toContain("email_hash");
    expect(sql).not.toMatch(/^\s*email\s+text/m);
  });
});
