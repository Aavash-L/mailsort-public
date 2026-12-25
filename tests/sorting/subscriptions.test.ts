import { describe, expect, it } from "vitest";
import { cursorFor, toInfo, RENEW_BEFORE_MS } from "@/lib/sorting/subscriptions";
import type { ProviderSubscription } from "@/lib/db/types";

function row(overrides: Partial<ProviderSubscription> = {}): ProviderSubscription {
  return {
    id: "sub-row",
    org_id: "org-1",
    mailbox_id: "mb-1",
    provider: "gmail",
    subscription_id: null,
    resource: "projects/p/topics/t",
    client_state: "state",
    history_id: "12345",
    delta_link: null,
    delta_state: {},
    expires_at: new Date(Date.now() + 604800000).toISOString(),
    status: "active",
    renew_failure_count: 0,
    last_renewed_at: null,
    last_delta_at: null,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...overrides,
  };
}

describe("cursorFor", () => {
  it("prefers the stored cursor when there is one", () => {
    expect(
      cursorFor(row({ delta_state: { kind: "gmail", historyId: "99999" } })),
    ).toEqual({ kind: "gmail", historyId: "99999" });
  });

  /** Rows written before delta_state existed still have to work. */
  it("falls back to the Gmail history column", () => {
    expect(cursorFor(row({ delta_state: {} }))).toEqual({
      kind: "gmail",
      historyId: "12345",
    });
  });

  it("falls back to an empty Outlook cursor", () => {
    expect(
      cursorFor(row({ provider: "outlook", delta_state: {}, history_id: null })),
    ).toEqual({ kind: "outlook", links: {} });
  });

  it("carries an Outlook cursor's per-folder links", () => {
    const cursor = cursorFor(
      row({
        provider: "outlook",
        delta_state: { kind: "outlook", links: { "folder-1": "link-1" } },
      }),
    );
    expect(cursor).toEqual({ kind: "outlook", links: { "folder-1": "link-1" } });
  });

  it("ignores a delta_state that is not a cursor", () => {
    expect(cursorFor(row({ delta_state: { nonsense: true } }))).toEqual({
      kind: "gmail",
      historyId: "12345",
    });
  });
});

describe("toInfo", () => {
  it("round-trips a row into the shape the adapter expects", () => {
    const info = toInfo(row({ subscription_id: "sub-1" }));
    expect(info.subscriptionId).toBe("sub-1");
    expect(info.clientState).toBe("state");
    expect(info.expiresAt).toBeInstanceOf(Date);
    expect(info.cursor).toEqual({ kind: "gmail", historyId: "12345" });
  });

  it("handles a subscription with no expiry", () => {
    expect(toInfo(row({ expires_at: null })).expiresAt).toBeNull();
  });
});

describe("renewal margin", () => {
  /**
   * Gmail's watch lasts seven days, Graph's just under three. Renewing a full
   * day early means a single failed cron run is never why a mailbox goes quiet.
   */
  it("leaves a full day of slack", () => {
    expect(RENEW_BEFORE_MS).toBe(24 * 60 * 60 * 1000);
  });
});
