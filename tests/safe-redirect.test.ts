import { describe, expect, it } from "vitest";
import {
  DEFAULT_REDIRECT,
  isSafeRedirectPath,
  safeRedirect,
} from "@/lib/safe-redirect";

/**
 * An open redirect on a sign-in flow is worth more to an attacker than most
 * bugs: the victim signs in for real, then lands somewhere that can show a
 * "session expired" form wearing this domain's credibility.
 */
const ORIGIN = "https://app.mailsort.test";

/** Written this way so the payloads survive being read and edited by hand. */
const BS = String.fromCharCode(92);
const NEWLINE = String.fromCharCode(10);
const NUL = String.fromCharCode(0);

describe("isSafeRedirectPath", () => {
  it("accepts ordinary in-app paths", () => {
    for (const path of [
      "/app",
      "/app/settings/billing",
      "/app/mailbox/abc?tab=review",
      "/app/onboarding/123#plan",
      "/",
    ]) {
      expect(isSafeRedirectPath(path), path).toBe(true);
    }
  });

  /** The one that `startsWith("/")` lets through. */
  it("rejects a protocol-relative path", () => {
    for (const path of ["//evil.com", "///evil.com", "//evil.com/app"]) {
      expect(isSafeRedirectPath(path), path).toBe(false);
    }
  });

  /** Browsers fold backslashes into slashes, so these are the same attack. */
  it("rejects the backslash variants", () => {
    for (const path of [
      "/" + BS + BS + "evil.com",
      BS + BS + "evil.com",
      "/app" + BS + "x",
    ]) {
      expect(isSafeRedirectPath(path), path).toBe(false);
    }
  });

  it("rejects an absolute URL, however it is dressed", () => {
    for (const path of [
      "https://evil.com",
      "http://evil.com",
      "javascript:alert(1)",
      "/javascript:alert(1)",
      "data:text/html,<script>",
    ]) {
      expect(isSafeRedirectPath(path), path).toBe(false);
    }
  });

  it("rejects control characters used to smuggle past checks", () => {
    expect(isSafeRedirectPath("/app" + NEWLINE + "//evil.com")).toBe(false);
    expect(isSafeRedirectPath("/" + NUL + "//evil.com")).toBe(false);
  });

  it("rejects anything that is not a string", () => {
    for (const value of [null, undefined, 42, {}, [], true]) {
      expect(isSafeRedirectPath(value)).toBe(false);
    }
  });

  it("rejects a bare path with no leading slash", () => {
    expect(isSafeRedirectPath("app")).toBe(false);
    expect(isSafeRedirectPath("evil.com")).toBe(false);
  });
});

describe("safeRedirect", () => {
  it("passes a safe path through, keeping query and hash", () => {
    expect(safeRedirect("/app/mailbox/1?tab=review#top", ORIGIN)).toBe(
      "/app/mailbox/1?tab=review#top",
    );
  });

  it("falls back rather than leaving the origin", () => {
    for (const path of ["//evil.com", "https://evil.com", "/" + BS + BS + "evil.com"]) {
      expect(safeRedirect(path, ORIGIN), path).toBe(DEFAULT_REDIRECT);
    }
  });

  /**
   * Traversal cannot escape an origin, but it can land somewhere the caller
   * did not mean; normalising is what the browser would do anyway.
   */
  it("normalises traversal to where it actually resolves", () => {
    expect(safeRedirect("/app/../settings", ORIGIN)).toBe("/settings");
  });

  it("honours a caller's own fallback", () => {
    expect(safeRedirect("//evil.com", ORIGIN, "/sign-in")).toBe("/sign-in");
  });

  it("falls back on anything unparseable", () => {
    expect(safeRedirect("/" + NUL, ORIGIN)).toBe(DEFAULT_REDIRECT);
  });
});
