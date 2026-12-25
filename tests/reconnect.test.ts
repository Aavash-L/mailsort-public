import { describe, expect, it } from "vitest";
import { daysUntilExpiry, reconnectHref } from "@/components/mailbox/reconnect";
import type { Mailbox } from "@/lib/db/types";

/**
 * While the Google app is unverified, refresh tokens die after seven days.
 * Reconnecting is therefore a weekly chore for every user, not a rare
 * recovery path, so it has to be short and it has to be announced early.
 */
const gmail = {
  id: "mb-1",
  provider: "gmail",
  email_address: "sam@example.com",
  connected_at: new Date().toISOString(),
} as unknown as Mailbox;

const daysAgo = (n: number) =>
  new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

describe("the reconnect link", () => {
  it("skips the account chooser and comes back where it started", () => {
    const url = new URL(reconnectHref(gmail), "https://mailsort.app");
    expect(url.pathname).toBe("/api/auth/google/start");
    expect(url.searchParams.get("intent")).toBe("connect");
    // Without the hint Google asks which account, every single week.
    expect(url.searchParams.get("loginHint")).toBe("sam@example.com");
    expect(url.searchParams.get("redirectTo")).toBe("/app/mailbox/mb-1");
  });

  it("sends an Outlook mailbox to Microsoft", () => {
    const url = new URL(
      reconnectHref({ ...gmail, provider: "outlook" } as Mailbox),
      "https://mailsort.app",
    );
    expect(url.pathname).toBe("/api/auth/microsoft/start");
  });

  /** redirectTo is validated as a safe path, so it must stay relative. */
  it("builds a redirect the start route will accept", () => {
    const redirect = new URL(
      reconnectHref(gmail),
      "https://mailsort.app",
    ).searchParams.get("redirectTo")!;
    expect(redirect.startsWith("/")).toBe(true);
    expect(redirect).not.toMatch(/^\/\//);
  });
});

describe("counting down to expiry", () => {
  it("gives seven days on a fresh connection", () => {
    expect(daysUntilExpiry(gmail)).toBe(7);
  });

  it("counts down, and goes negative once it has lapsed", () => {
    expect(daysUntilExpiry({ ...gmail, connected_at: daysAgo(5) } as Mailbox)).toBe(2);
    expect(
      daysUntilExpiry({ ...gmail, connected_at: daysAgo(9) } as Mailbox),
    ).toBeLessThan(0);
  });

  /** Only Google expires grants this way; Outlook must not be warned about. */
  it("says nothing about Outlook", () => {
    expect(
      daysUntilExpiry({ ...gmail, provider: "outlook" } as Mailbox),
    ).toBeNull();
  });

  it("says nothing when the connection date is unknown", () => {
    expect(daysUntilExpiry({ ...gmail, connected_at: null } as Mailbox)).toBeNull();
  });
});
