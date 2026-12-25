import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Next's env precedence is the trap here, and it fails silently.
 *
 * .env.local is loaded in every environment and outranks .env.production, so
 * a developer's localhost URL sitting in .env.local gets compiled into the
 * production bundle. That shipped once: the live app sent
 * http://localhost:3000 as its OAuth redirect_uri, which no provider accepts,
 * and nothing errored at build time.
 *
 * Environment-specific values therefore live in environment-specific files,
 * and this checks they stay there.
 */
const root = path.resolve(__dirname, "..");
const read = (f: string) =>
  existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), "utf8") : "";

const SHADOWING = ["NEXT_PUBLIC_APP_URL", "INNGEST_DEV"];

describe("environment files", () => {
  it("keep environment-specific values out of .env.local", () => {
    const local = read(".env.local");
    if (!local) return; // CI has no .env.local; nothing to shadow.
    for (const key of SHADOWING) {
      expect(
        new RegExp(`^${key}=`, "m").test(local),
        `${key} in .env.local shadows .env.production in the production build`,
      ).toBe(false);
    }
  });

  it("commit the production values, so a fresh clone deploys correctly", () => {
    const production = read(".env.production");
    expect(production).toMatch(/^NEXT_PUBLIC_APP_URL=https:\/\//m);
    // A production Worker in Inngest dev mode runs no jobs and says nothing.
    expect(production).toMatch(/^INNGEST_DEV=0$/m);
  });

  it("commit the development values too", () => {
    const development = read(".env.development");
    expect(development).toMatch(/^NEXT_PUBLIC_APP_URL=http:\/\/localhost/m);
    expect(development).toMatch(/^INNGEST_DEV=1$/m);
  });

  /** Committing these is deliberate; committing a secret would not be. */
  it("never commit a secret in them", () => {
    for (const file of [".env.production", ".env.development"]) {
      const body = read(file);
      expect(body, file).not.toMatch(/sk_live|sk_test|re_[A-Za-z0-9]{10}|sb_secret|whsec_/);
      for (const line of body.split("\n")) {
        const key = line.split("=")[0]?.trim() ?? "";
        if (!key || key.startsWith("#")) continue;
        expect(
          key.startsWith("NEXT_PUBLIC_") || ["INNGEST_DEV"].includes(key),
          `${file} holds ${key}, which is not obviously public`,
        ).toBe(true);
      }
    }
  });
});
