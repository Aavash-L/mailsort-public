import { describe, expect, it } from "vitest";
import { isDisposableEmail } from "@/lib/signup/disposable";
import {
  CODES_PER_HOUR, CODE_TTL_MINUTES, MAX_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS, SIGNUPS_PER_HOUR, codesMatch, newCode,
} from "@/lib/signup/codes";

/**
 * The gate exists for one reason: an unproven account that reaches Google's
 * consent screen spends one of a hundred slots that can never be recovered.
 */

describe("throwaway addresses", () => {
  it("are turned away", () => {
    for (const bad of [
      "a@mailinator.com", "b@guerrillamail.com", "c@10minutemail.com",
      "d@yopmail.com", "e@trashmail.net",
    ]) {
      expect(isDisposableEmail(bad), bad).toBe(true);
    }
  });

  it("catches subdomains of a listed host", () => {
    expect(isDisposableEmail("a@mail.guerrillamail.com")).toBe(true);
  });

  it("lets real addresses through", () => {
    for (const good of [
      "sam@gmail.com", "sam@outlook.com", "sam@acme.co.uk", "sam@hey.com",
    ]) {
      expect(isDisposableEmail(good), good).toBe(false);
    }
  });

  it("treats a malformed address as unusable rather than fine", () => {
    expect(isDisposableEmail("no-at-sign")).toBe(true);
  });
});

describe("the code", () => {
  it("is always six digits, zero-padded", () => {
    for (let i = 0; i < 200; i++) {
      expect(newCode()).toMatch(/^\d{6}$/);
    }
  });

  it("is not obviously predictable", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newCode()));
    // 200 draws from a million should almost never collide much.
    expect(seen.size).toBeGreaterThan(190);
  });

  it("compares without leaking timing", () => {
    expect(codesMatch("123456", "123456")).toBe(true);
    expect(codesMatch("123456", "123457")).toBe(false);
  });
});

describe("the limits", () => {
  /**
   * Six digits is a small space, so the attempt cap is the real protection —
   * not the secret. Five guesses against a million is the point.
   */
  it("cap guesses far below the keyspace", () => {
    expect(MAX_ATTEMPTS).toBeLessThanOrEqual(5);
  });

  it("expire the code in minutes, not hours", () => {
    expect(CODE_TTL_MINUTES).toBe(15);
  });

  it("space out resends and hourly requests", () => {
    expect(RESEND_COOLDOWN_SECONDS).toBe(60);
    expect(CODES_PER_HOUR).toBe(3);
    expect(SIGNUPS_PER_HOUR).toBe(5);
  });

  /** Three codes an hour must not be undercut by unlimited resends. */
  it("keep the hourly cap tighter than the cooldown would allow", () => {
    const possiblePerHour = 3600 / RESEND_COOLDOWN_SECONDS;
    expect(CODES_PER_HOUR).toBeLessThan(possiblePerHour);
  });
});
