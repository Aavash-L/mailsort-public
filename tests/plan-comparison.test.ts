import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PLANS } from "@/lib/billing/plans";

/**
 * The comparison table reads every number from the plan definitions rather
 * than restating them. A pricing page that hardcodes its own figures is a
 * pricing page that eventually promises something the app refuses to do.
 */
const source = readFileSync(
  path.resolve(__dirname, "../src/components/marketing/plan-comparison.tsx"),
  "utf8",
);

describe("the plan comparison", () => {
  it("derives its numbers instead of hardcoding them", () => {
    // Every figure that differs between plans, as a literal in the markup.
    for (const n of ["100", "75", "300", "750", "25", "100"]) {
      const asCell = new RegExp(`>\\s*${n}\\s*<`);
      expect(asCell.test(source), `${n} looks hardcoded in the table`).toBe(false);
    }
    expect(source).toContain("p.limits.");
  });

  it("covers the limits the app actually enforces", () => {
    for (const limit of [
      "emailsLifetime", "backfillWindowDays", "mailboxes",
      "maxFolders", "teamMembers", "sharedMailboxes", "orgRules",
    ]) {
      expect(source, `${limit} is enforced but not shown`).toContain(limit);
    }
  });

  it("shows both shapes of the AI allowance", () => {
    expect(source).toContain("aiRequestsLifetime");
    expect(source).toContain("aiRequestsPerPeriod");
  });

  /** A table is the one thing allowed to scroll sideways on a phone. */
  it("stays readable on a narrow screen", () => {
    expect(source).toContain("overflow-x-auto");
  });

  it("names every self-serve plan", () => {
    for (const id of ["free", "pro", "creator", "team"] as const) {
      expect(PLANS[id].name).toBeTruthy();
    }
    expect(source).toContain("SELF_SERVE_PLANS");
  });
});

/**
 * The catch-up window appears both as a number the sorter enforces and as a
 * sentence in the pricing table. They were written separately, so raising one
 * could leave the other advertising a window the product does not honour.
 */
describe("catch-up windows say what the product does", () => {
  it("never advertises a window that differs from the enforced one", () => {
    for (const plan of Object.values(PLANS)) {
      const days = plan.limits.backfillWindowDays;
      for (const feature of plan.features) {
        const stated = feature.match(/(\d+)[- ]day catch-?up/i);
        if (!stated) continue;
        expect(Number(stated[1]), `${plan.id}: "${feature}"`).toBe(days);
      }
    }
  });

  it("gives every paid plan at least as long a window as Free", () => {
    const free = PLANS.free.limits.backfillWindowDays;
    for (const plan of Object.values(PLANS)) {
      if (plan.id === "free") continue;
      expect(plan.limits.backfillWindowDays, plan.id).toBeGreaterThanOrEqual(free);
    }
  });
});
