import { describe, expect, it } from "vitest";
import {
  SECURITY_HEADERS,
  applySecurityHeaders,
  httpsUrl,
  isPlainHttp,
} from "@/lib/security-headers";

/**
 * Cloudflare terminates TLS, so the Worker cannot tell how the browser
 * connected by looking at its own URL. Getting this wrong in either direction
 * is bad: miss a plaintext request and a session cookie travels in clear;
 * misread an https request and every page is a redirect loop.
 */

function req(url: string, headers: Record<string, string> = {}) {
  return new Request(url, { headers });
}

describe("spotting a plaintext request", () => {
  it("trusts the forwarded protocol over the inner url", () => {
    // What every real request through Cloudflare looks like.
    expect(isPlainHttp(req("http://getmailsort.com/app", { "x-forwarded-proto": "https" }))).toBe(false);
    expect(isPlainHttp(req("https://getmailsort.com/app", { "x-forwarded-proto": "http" }))).toBe(true);
  });

  it("reads only the first hop of a chain", () => {
    expect(isPlainHttp(req("http://x.test/", { "x-forwarded-proto": "http, https" }))).toBe(true);
    expect(isPlainHttp(req("http://x.test/", { "x-forwarded-proto": "https, http" }))).toBe(false);
  });

  it("falls back to the url when nothing forwarded it", () => {
    expect(isPlainHttp(req("http://x.test/"))).toBe(true);
    expect(isPlainHttp(req("https://x.test/"))).toBe(false);
  });

  it("never redirects a loopback host, which has no certificate", () => {
    expect(isPlainHttp(req("http://localhost:3000/"))).toBe(false);
    expect(isPlainHttp(req("http://127.0.0.1:3000/app"))).toBe(false);
    // Only the exact loopback names count, not a lookalike subdomain.
    expect(isPlainHttp(req("http://localhost.getmailsort.com/"))).toBe(true);
  });

  it("keeps the path and query when upgrading", () => {
    expect(httpsUrl(req("http://getmailsort.com/sign-in?next=/app"))).toBe(
      "https://getmailsort.com/sign-in?next=/app",
    );
  });

  it("drops an explicit port so :80 does not survive the upgrade", () => {
    expect(httpsUrl(req("http://getmailsort.com:80/app"))).toBe(
      "https://getmailsort.com/app",
    );
  });
});

describe("the headers themselves", () => {
  it("carries HSTS, nosniff, no framing and a referrer policy", () => {
    const response = applySecurityHeaders(new Response("hi"));
    expect(response.headers.get("Strict-Transport-Security")).toContain("max-age=63072000");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });

  it("refuses to be framed and pins where scripts may come from", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"]!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it("upgrades insecure requests everywhere but a loopback host", () => {
    const live = applySecurityHeaders(new Response("hi"), req("https://getmailsort.com/"));
    expect(live.headers.get("Content-Security-Policy")).toContain("upgrade-insecure-requests");
    const local = applySecurityHeaders(new Response("hi"), req("http://localhost:3000/"));
    expect(local.headers.get("Content-Security-Policy")).not.toContain("upgrade-insecure-requests");
    expect(local.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    // The development-only loosening must never reach a real host.
    expect(live.headers.get("Content-Security-Policy")).not.toContain("unsafe-eval");
    expect(live.headers.get("Content-Security-Policy")).not.toMatch(/connect-src[^;]*ws:/);
  });

  it("still lets Turnstile load, or the signup form cannot render", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"]!;
    expect(csp).toContain("https://challenges.cloudflare.com");
    expect(csp).toMatch(/frame-src[^;]*challenges\.cloudflare\.com/);
  });

  it("still lets the browser reach Supabase", () => {
    expect(SECURITY_HEADERS["Content-Security-Policy"]).toMatch(
      /connect-src[^;]*supabase\.co/,
    );
  });
});
