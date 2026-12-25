import { describe, expect, it, vi, beforeEach } from "vitest";

const store = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      store.has(name) ? { name, value: store.get(name)! } : undefined,
    set: (name: string, value: string) => store.set(name, value),
    delete: (name: string) => store.delete(name),
    getAll: () => [...store].map(([name, value]) => ({ name, value })),
  }),
}));

const { writeOAuthState, consumeOAuthState, OAUTH_STATE_COOKIE } = await import(
  "@/lib/oauth/state-cookie"
);

const validState = () => ({
  state: "a".repeat(32),
  verifier: "v".repeat(43),
  nonce: "n".repeat(22),
  provider: "google" as const,
  intent: "signin" as const,
  redirectTo: "/app",
  createdAt: Date.now(),
});

beforeEach(() => store.clear());

describe("oauth state cookie", () => {
  it("round-trips a valid state", async () => {
    const state = validState();
    await writeOAuthState(state);
    await expect(consumeOAuthState(state.state)).resolves.toMatchObject({
      provider: "google",
      intent: "signin",
      verifier: state.verifier,
    });
  });

  it("is single use", async () => {
    const state = validState();
    await writeOAuthState(state);
    await consumeOAuthState(state.state);
    await expect(consumeOAuthState(state.state)).resolves.toBeNull();
  });

  it("rejects a state parameter the attacker chose", async () => {
    const state = validState();
    await writeOAuthState(state);
    await expect(consumeOAuthState("b".repeat(32))).resolves.toBeNull();
  });

  it("rejects a state of a different length without leaking timing", async () => {
    const state = validState();
    await writeOAuthState(state);
    await expect(consumeOAuthState("short")).resolves.toBeNull();
  });

  it("expires after ten minutes", async () => {
    await writeOAuthState({
      ...validState(),
      createdAt: Date.now() - 11 * 60 * 1000,
    });
    await expect(consumeOAuthState("a".repeat(32))).resolves.toBeNull();
  });

  it("rejects a tampered cookie body", async () => {
    store.set(OAUTH_STATE_COOKIE, "{not json");
    await expect(consumeOAuthState("a".repeat(32))).resolves.toBeNull();
  });

  it("rejects an open redirect in redirectTo", async () => {
    store.set(
      OAUTH_STATE_COOKIE,
      JSON.stringify({ ...validState(), redirectTo: "https://evil.example.com" }),
    );
    await expect(consumeOAuthState("a".repeat(32))).resolves.toBeNull();
  });

  it("returns nothing when no cookie was ever set", async () => {
    await expect(consumeOAuthState("a".repeat(32))).resolves.toBeNull();
  });
});
