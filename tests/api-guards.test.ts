import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The origin check only works if every route actually hands its request to
 * the guard. That is one forgettable argument on twenty-odd call sites, and
 * forgetting it fails silently — the route still works, it is just open
 * again. So the rule is checked here rather than trusted.
 */
const API = path.resolve(__dirname, "../src/app/api");

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return entry === "route.ts" ? [full] : [];
  });
}

describe("every guarded route passes its request", () => {
  const files = routeFiles(API);

  it("finds the routes at all", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const name = path.relative(API, file);
    if (!/authorize(Mailbox|Org)\(/.test(source)) continue;

    it(`${name} gives the guard its request`, () => {
      const calls = source.match(/authorize(?:Mailbox|Org)\([^)]*\)/g) ?? [];
      for (const call of calls) {
        expect(call, `${name}: ${call}`).toMatch(/\brequest\b/);
      }
    });
  }
});

describe("webhooks", () => {
  /**
   * Stripe posts from Stripe's servers, so an origin check would reject every
   * real call. Its authentication is the signature on the raw body.
   */
  it("do not use the browser guards", () => {
    for (const name of ["stripe", "google", "microsoft"]) {
      const source = readFileSync(path.join(API, "webhooks", name, "route.ts"), "utf8");
      expect(source, name).not.toMatch(/authorize(Mailbox|Org)\(/);
      expect(source, name).not.toMatch(/rejectCrossSiteWrite/);
    }
  });

  it("verify the Stripe signature instead", () => {
    const source = readFileSync(path.join(API, "webhooks/stripe/route.ts"), "utf8");
    expect(source).toMatch(/constructEvent|signature/i);
  });
});
