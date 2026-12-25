import { describe, expect, it } from "vitest";
import { MAX_SKEW_MS, signBody, verifySignature } from "@/lib/internal/signature";

const secret = "k".repeat(40);

describe("Worker ↔ poller signatures", () => {
  it("verifies its own signature and nothing altered", async () => {
    const header = await signBody({ secret, direction: "app-to-poller", body: '{"a":1}' });
    expect(await verifySignature({ secret, direction: "app-to-poller", body: '{"a":1}', header })).toBe(true);
    expect(await verifySignature({ secret, direction: "app-to-poller", body: '{"a":2}', header })).toBe(false);
    expect(await verifySignature({ secret: "j".repeat(40), direction: "app-to-poller", body: '{"a":1}', header })).toBe(false);
  });

  it("cannot be replayed in the other direction or after the window", async () => {
    const now = 1_800_000_000_000;
    const header = await signBody({ secret, direction: "poller-to-app", body: "{}", now });
    expect(await verifySignature({ secret, direction: "app-to-poller", body: "{}", header, now })).toBe(false);
    expect(await verifySignature({ secret, direction: "poller-to-app", body: "{}", header, now: now + MAX_SKEW_MS + 1 })).toBe(false);
    expect(await verifySignature({ secret, direction: "poller-to-app", body: "{}", header, now })).toBe(true);
  });

  it("refuses short secrets and missing headers outright", async () => {
    const header = await signBody({ secret: "short", direction: "app-to-poller", body: "{}" });
    expect(await verifySignature({ secret: "short", direction: "app-to-poller", body: "{}", header })).toBe(false);
    expect(await verifySignature({ secret, direction: "app-to-poller", body: "{}", header: null })).toBe(false);
  });
});
