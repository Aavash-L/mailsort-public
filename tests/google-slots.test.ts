import { describe, expect, it, beforeEach, vi } from "vitest";

/**
 * Google's cap is for the lifetime of the Cloud project and cannot be reset,
 * so the arithmetic around it is worth pinning down. Getting it wrong once
 * costs the project permanently.
 */

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ rpc }),
}));
const sendEmail = vi.fn(async (_message: { subject: string }) => true);
vi.mock("@/lib/email/send", () => ({
  sendEmail,
  operatorAddress: () => "ops@example.com",
}));

const {
  BANNER_AT, CLOSE_AT, GOOGLE_SLOT_CAP, WARN_AT,
  claimGoogleSlot, describeSlots, hashSubject,
} = await import("@/lib/google/slots");

beforeEach(() => {
  delete process.env.GOOGLE_VERIFIED;
  rpc.mockReset();
  sendEmail.mockClear();
});

describe("slot thresholds", () => {
  it("stay open until the close point, then shut", () => {
    expect(describeSlots(0).signupsOpen).toBe(true);
    expect(describeSlots(CLOSE_AT - 1).signupsOpen).toBe(true);
    expect(describeSlots(CLOSE_AT).signupsOpen).toBe(false);
  });

  /** Ten in reserve for people already mid-signup when the wall arrives. */
  it("close before the real cap, not at it", () => {
    expect(CLOSE_AT).toBeLessThan(GOOGLE_SLOT_CAP);
    expect(describeSlots(CLOSE_AT).remaining).toBe(GOOGLE_SLOT_CAP - CLOSE_AT);
  });

  it("raise the banner at the banner point", () => {
    expect(describeSlots(BANNER_AT - 1).showBanner).toBe(false);
    expect(describeSlots(BANNER_AT).showBanner).toBe(true);
  });

  it("warn early enough for verification to finish", () => {
    expect(WARN_AT).toBeLessThan(BANNER_AT);
  });
});

describe("once verified", () => {
  it("lifts every limit without touching the code", () => {
    process.env.GOOGLE_VERIFIED = "true";
    const state = describeSlots(99_999);
    expect(state.unlimited).toBe(true);
    expect(state.signupsOpen).toBe(true);
    expect(state.showBanner).toBe(false);
  });

  it("does not even count", async () => {
    process.env.GOOGLE_VERIFIED = "true";
    await claimGoogleSlot("sub-1");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("claiming a slot", () => {
  it("stores a hash, never the Google subject", async () => {
    rpc.mockResolvedValue({ data: [{ used: 1, first_time: true }], error: null });
    await claimGoogleSlot("112233445566");

    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("claim_google_slot");
    expect(args.p_subject_hash).not.toContain("112233445566");
    expect(args.p_subject_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashes the same subject the same way, and others differently", () => {
    expect(hashSubject("a")).toBe(hashSubject("a"));
    expect(hashSubject("a")).not.toBe(hashSubject("b"));
  });

  /** Bookkeeping must never be able to block a sign-in. */
  it("survives the database refusing", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } })
       .mockResolvedValueOnce({ data: 7, error: null });
    await expect(claimGoogleSlot("sub")).resolves.toMatchObject({ used: 7 });
  });
});

describe("the operator warning", () => {
  it("goes out on the first crossing and not after", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "claim_google_slot"
        ? { data: [{ used: WARN_AT, first_time: true }], error: null }
        : { data: true, error: null },
    );
    await claimGoogleSlot("sub-1");
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(sendEmail.mock.calls[0]![0].subject).toContain(String(WARN_AT));

    // claim_alert says "already sent" the second time.
    sendEmail.mockClear();
    rpc.mockImplementation(async (fn: string) =>
      fn === "claim_google_slot"
        ? { data: [{ used: WARN_AT + 1, first_time: true }], error: null }
        : { data: false, error: null },
    );
    await claimGoogleSlot("sub-2");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("stays quiet below the warning point", async () => {
    rpc.mockResolvedValue({ data: [{ used: WARN_AT - 1, first_time: true }], error: null });
    await claimGoogleSlot("sub");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  /** A returning account is not a new signup and must not re-trigger anything. */
  it("stays quiet when the account was already counted", async () => {
    rpc.mockResolvedValue({ data: [{ used: BANNER_AT, first_time: false }], error: null });
    await claimGoogleSlot("sub");
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
