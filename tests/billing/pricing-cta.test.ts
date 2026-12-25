import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PLANS, SELF_SERVE_PLANS } from "@/lib/billing/plans";

const src = (p: string) => readFileSync(path.resolve(__dirname, "../../src", p), "utf8");

/**
 * A pricing button has one job: say what happens, then do that.
 *
 * "Choose Pro in Billing" described our navigation rather than what the
 * person gets, and "Start free, then Pro" promised a trial and a purchase in
 * the same click without saying which was about to happen.
 */
describe("pricing calls to action", () => {
  const pricing = src("components/marketing/pricing.tsx");

  it("no longer sends people to a page instead of an outcome", () => {
    // Only what gets rendered: a comment explaining the old wording is not
    // the old wording, and matching prose would fail on its own rationale.
    const labels = [...pricing.matchAll(/label = ([\s\S]*?);\n/g)]
      .map(([, expr]) => expr)
      .join("\n");
    expect(labels).not.toMatch(/in Billing/);
    expect(labels).not.toMatch(/Start free, then/);
    expect(labels).toContain("Get ");
  });

  it("names the purchase plainly", () => {
    expect(pricing).toContain("`Get ${plan.name}`");
  });

  it("offers the trial as a trial", () => {
    expect(pricing).toContain('"Try free"');
  });

  /** Arriving on Billing must not be a purchase; Stripe takes the card. */
  it("points paid buttons at billing rather than straight at checkout", () => {
    expect(pricing).toContain("/app/settings/billing?plan=");
    expect(pricing).not.toMatch(/api\/billing\/checkout/);
  });

  it("carries the chosen plan through signing up", () => {
    expect(pricing).toContain("/sign-up?next=");
    // Validated at every hop rather than trusted.
    expect(src("app/sign-up/page.tsx")).toContain("isSafeRedirectPath");
    expect(src("app/verify/page.tsx")).toContain("isSafeRedirectPath");
    expect(src("components/auth/signup-form.tsx")).toContain("/verify?next=");
  });

  it("checks the plan in the url against the ones that can be bought", () => {
    const page = src("app/app/settings/billing/page.tsx");
    expect(page).toContain("SELF_SERVE_PLANS");
    expect(page).toContain("preselect");
  });
});

describe("the pricing section's shape", () => {
  const pricing = src("components/marketing/pricing.tsx");

  /** Free is a trial, not a fourth column to be compared against three. */
  it("shows three paid cards with the trial introduced above them", () => {
    expect(pricing).toContain("const CARDS: BillingPlan[] = [...SELF_SERVE_PLANS]");
    expect(SELF_SERVE_PLANS).toHaveLength(3);
    expect(pricing).toContain("TrialBanner");
    expect(pricing).toContain("md:grid-cols-3");
  });

  it("promises only the quota behaviour that is implemented", () => {
    expect(pricing).toContain("No automatic extra charges");
    expect(pricing).toContain("sorting pauses and new mail stays in your inbox");
  });

  it("keeps each card to three benefits", () => {
    expect(pricing).toContain("plan.features.slice(0, 3)");
    for (const id of SELF_SERVE_PLANS) {
      expect(PLANS[id].features.length, id).toBeLessThanOrEqual(3);
    }
  });

  it("still shows the real annual charge behind the yearly toggle", () => {
    expect(pricing).toContain("billed once a year");
    expect(pricing).toContain('priceCents(plan, "annual")');
    for (const id of SELF_SERVE_PLANS) {
      const plan = PLANS[id];
      expect(plan.annualCents, id).toBeGreaterThan(0);
      expect(plan.annualCents!, id).toBeLessThan(plan.monthlyCents! * 12);
    }
  });

  /** Already on the page in the hero; pricing points at it. */
  it("points at the worked example rather than shipping a second one", () => {
    expect(pricing).toContain('href="#demo"');
    expect(src("app/page.tsx")).toContain('id="demo"');
  });
});
