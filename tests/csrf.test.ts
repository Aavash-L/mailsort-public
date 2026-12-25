import { describe, expect, it } from "vitest";
import { isCrossSiteWrite } from "@/lib/csrf";

/**
 * The attack: a page on another site auto-submits a hidden form, the browser
 * attaches the user's cookies, and something destructive happens. Being
 * signed in is not consent.
 */
function req(
  headers: Record<string, string>,
  method = "POST",
  path = "/api/account/delete",
): Request {
  return new Request(`https://mailsort.app${path}`, { method, headers });
}

describe("writes from another site", () => {
  it("are refused", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(isCrossSiteWrite(req({ "sec-fetch-site": "cross-site" }, method)), method).toBe(true);
    }
    expect(isCrossSiteWrite(req({ "sec-fetch-site": "same-site" }))).toBe(true);
    expect(isCrossSiteWrite(req({ origin: "https://evil.example" }))).toBe(true);
    expect(isCrossSiteWrite(req({ origin: "null" }))).toBe(true);
  });

  it("are allowed from our own pages", () => {
    expect(isCrossSiteWrite(req({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossSiteWrite(req({ origin: "https://mailsort.app" }))).toBe(false);
  });

  /** A typed address or a bookmark; no other site can cause one. */
  it("are allowed for a direct navigation", () => {
    expect(isCrossSiteWrite(req({ "sec-fetch-site": "none" }))).toBe(false);
  });
});

describe("reads", () => {
  /** A cross-site GET is an ordinary inbound link; RLS decides what it sees. */
  it("are never blocked", () => {
    for (const method of ["GET", "HEAD"]) {
      expect(
        isCrossSiteWrite(req({ "sec-fetch-site": "cross-site" }, method)),
        method,
      ).toBe(false);
    }
  });
});

describe("a request with no origin signal at all", () => {
  /**
   * We cannot tell a stripped-header browser from curl, so the tiebreaker is
   * what actually makes forgery possible. This is the branch that used to
   * wave everything through.
   */
  it("is refused when it carries cookies", () => {
    expect(isCrossSiteWrite(req({ cookie: "sb-access-token=abc" }))).toBe(true);
  });

  it("is allowed when it carries none", () => {
    expect(isCrossSiteWrite(req({}))).toBe(false);
  });
});

describe("signature-authenticated endpoints", () => {
  /**
   * Stripe, Google, Microsoft and Inngest post from their own servers with no
   * browser headers. An origin rule would reject every real delivery, and
   * they do not rely on cookies in the first place.
   */
  it("are exempt, even with a hostile-looking origin", () => {
    for (const path of [
      "/api/webhooks/stripe",
      "/api/webhooks/google",
      "/api/webhooks/microsoft",
      "/api/inngest",
    ]) {
      expect(
        isCrossSiteWrite(req({ "sec-fetch-site": "cross-site" }, "POST", path)),
        path,
      ).toBe(false);
    }
  });

  it("does not exempt something merely starting with the same letters", () => {
    expect(
      isCrossSiteWrite(req({ "sec-fetch-site": "cross-site" }, "POST", "/api/webhooksy")),
    ).toBe(true);
  });
});
