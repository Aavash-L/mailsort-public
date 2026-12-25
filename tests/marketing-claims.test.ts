import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * The homepage makes promises a security review will check. These pin the
 * ones that are easiest to break with a well-meaning copy edit.
 */
const src = (p: string) =>
  readFileSync(path.resolve(__dirname, "..", "src", p), "utf8");

const marketingDir = path.resolve(__dirname, "..", "src/components/marketing");
const marketing = readdirSync(marketingDir)
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => [f, readFileSync(path.join(marketingDir, f), "utf8")] as const);
const publicCopy = [["app/page.tsx", src("app/page.tsx")] as const, ...marketing];

describe("the homepage demo", () => {
  const demo = src("components/marketing/inbox-demo.tsx");

  it("never talks to a server or a real mailbox", () => {
    expect(demo).not.toMatch(/\bfetch\(|\/api\/|supabase/);
  });

  it("moves nothing before the approval click", () => {
    const approve = demo.indexOf("function approve()");
    expect(approve).toBeGreaterThan(-1);
    // Every place a message is marked as leaving sits inside approve().
    const replay = demo.indexOf("function replay()");
    for (const match of demo.matchAll(/"leaving" \}\)/g)) {
      expect(match.index).toBeGreaterThan(approve);
      expect(match.index).toBeLessThan(replay);
    }
    expect(demo).toContain('if (phase !== "proposed") return;');
  });

  it("says it is an example", () => {
    expect(demo).toContain("Interactive demo");
    expect(demo).toMatch(/fictional/i);
  });
});

describe("marketing copy", () => {
  it("claims no popularity it cannot show", () => {
    for (const [file, text] of publicCopy) {
      expect(text, file).not.toMatch(/most popular|best seller|trusted by/i);
    }
  });

  /**
   * The preview line is sent to the model, so "never reads your email" or
   * "doesn't read message bodies" would not be true.
   */
  it("does not claim mail is never read", () => {
    for (const [file, text] of publicCopy) {
      expect(text, file).not.toMatch(/never reads?|doesn[’']t read|does not read|no access to/i);
    }
  });

  /** Free catches up 7 days, paid 14: the numbers come from the plans. */
  it("reads catch-up windows from the plan definitions", () => {
    for (const [file, text] of publicCopy) {
      expect(text, file).not.toMatch(/\b(7|14)[- ]days?\b/);
    }
    expect(src("components/marketing/faq.tsx")).toContain("backfillWindowDays");
    expect(src("components/marketing/how-it-works.tsx")).toContain("backfillWindowDays");
  });

  it("offers a yearly price only alongside what is actually charged", () => {
    const pricing = src("components/marketing/pricing.tsx");
    expect(pricing).toContain("billed once a year");
    expect(pricing).toContain('priceCents(plan, "annual")');
  });
});

describe("OAuth start links", () => {
  /** A prefetch would set state cookies and hit the provider unasked. */
  it("are never prefetched", () => {
    expect(src("components/auth/provider-buttons.tsx")).toContain("prefetch={false}");
  });
});
