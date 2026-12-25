import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Password accounts were shipped able to sign up and unable to sign back in,
 * and with no way to recover a forgotten password. Both are lockouts, and
 * both are the sort of gap that only shows up when a real person hits it.
 */
const read = (p: string) =>
  readFileSync(path.resolve(__dirname, "..", "src", p), "utf8");

describe("a password account can get back in", () => {
  it("has a sign-in route", () => {
    const route = read("app/api/signin/route.ts");
    expect(route).toContain("signInWithPassword");
  });

  it("has the form on the sign-in page", () => {
    expect(read("app/sign-in/page.tsx")).toContain("SigninForm");
  });

  it("can reset a forgotten password", () => {
    const route = read("app/api/password/route.ts");
    expect(route).toContain("updateUserById");
    expect(read("components/auth/signin-form.tsx")).toContain("/forgot-password");
  });
});

describe("neither route reveals who has an account", () => {
  /**
   * A different message for "no such user" turns the form into a way of
   * asking whether an address is registered here.
   */
  it("answers a bad password and an unknown address identically", () => {
    const route = read("app/api/signin/route.ts");
    const messages = route.match(/error: "[^"]+"/g) ?? [];
    const mismatch = messages.filter((m) => /don't match/.test(m));
    expect(mismatch.length).toBeGreaterThan(0);
    expect(route).not.toMatch(/no such user|not found.*account|unknown address/i);
  });

  it("answers a reset request the same way whether or not the account exists", () => {
    const route = read("app/api/password/route.ts");
    // The success message is built once, outside any conditional.
    expect(route).toContain("If that address has an account");
    const asked = route.slice(route.indexOf("export async function POST"));
    expect(asked).not.toMatch(/status: 404/);
  });
});

describe("codes are scoped to what they were issued for", () => {
  /**
   * One table serves signup and reset. A signup code spendable as a reset
   * code would let anyone who intercepted one take the account over.
   */
  it("passes a purpose through every layer", () => {
    expect(read("lib/signup/codes.ts")).toContain("CodePurpose");
    expect(read("app/api/password/route.ts")).toContain('purpose: "reset"');
  });

  it("only stamps verified_at for a signup code", () => {
    const migration = readFileSync(
      path.resolve(__dirname, "../supabase/migrations/0019_verification_purpose.sql"),
      "utf8",
    );
    const stamp = migration.indexOf("set verified_at = now()");
    const guard = migration.lastIndexOf("if p_purpose = 'signup' then", stamp);
    expect(guard).toBeGreaterThan(-1);
  });
});

describe("the front door", () => {
  /** Sending a new visitor to a sign-in page is a step they have to undo. */
  it("points new visitors at sign-up", () => {
    expect(read("components/session-aware-nav.tsx")).toContain(
      'signedOutHref = "/sign-up"',
    );
  });
});
