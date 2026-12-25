import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PLANS, SELF_SERVE_PLANS, exhaustedMessage, quotaFor } from "@/lib/billing/plans";

/**
 * A pricing page that says one number while the sorter enforces another is
 * how a product loses trust it cannot buy back. Everything customer-facing
 * reads the plan definitions, and these check that it stays that way.
 */

const src = (p: string) => readFileSync(path.resolve(__dirname, "../../src", p), "utf8");

const customerFacing = [
  "components/marketing/pricing.tsx",
  "components/marketing/plan-comparison.tsx",
  "components/marketing/faq.tsx",
  "components/settings/billing-settings.tsx",
  "components/settings/profile-settings.tsx",
  "components/mailbox/mailbox-overview.tsx",
];

describe("what the pricing page promises", () => {
  it("never claims sorting is unlimited", () => {
    for (const file of customerFacing) {
      const text = src(file).toLowerCase();
      expect(text, file).not.toContain("unlimited sorting");
      expect(text, file).not.toContain("sort without a limit");
    }
  });

  it("reads every allowance from the plan definitions rather than hard-coding one", () => {
    const comparison = src("components/marketing/plan-comparison.tsx");
    expect(comparison).toContain("limits.emailsPerPeriod");
    expect(comparison).toContain("limits.emailsLifetime");
    // A literal "3,000" in the table is a number that can drift from the one
    // the sorter enforces.
    expect(comparison).not.toMatch(/3,000|8,000|5,000/);

    const pricing = src("components/marketing/pricing.tsx");
    expect(pricing).toContain("limits.emailsPerPeriod");
    expect(pricing).not.toMatch(/3,000|8,000|5,000/);
  });

  it("describes Free as a one-time trial of a stated size", () => {
    const pricing = src("components/marketing/pricing.tsx");
    expect(pricing).toMatch(/Try it free on 100 emails/);
    expect(pricing).toMatch(/one time/i);
    expect(PLANS.free.limits.emailsLifetime).toBe(100);
  });

  it("leads each paid card with what it is for", () => {
    const pricing = src("components/marketing/pricing.tsx");
    expect(pricing).toContain("Keep your everyday email organized.");
    expect(pricing).toContain("More room for busy inboxes.");
    expect(pricing).toContain("Sorting for your whole team.");
  });

  /**
   * "Creator" asked a higher-volume buyer to identify as one before paying.
   * The plan key stays `creator` so subscriptions and Stripe price ids are
   * untouched; only the name a customer reads changed.
   */
  it("shows the volume plan as Plus while keeping its internal key", () => {
    expect(PLANS.creator.name).toBe("Plus");
    expect(PLANS.creator.id).toBe("creator");
    expect(SELF_SERVE_PLANS).toContain("creator");
  });

  it("never advertises a catch-up longer than the sorter allows", () => {
    for (const plan of Object.values(PLANS)) {
      expect(plan.limits.backfillWindowDays, plan.id).toBeLessThanOrEqual(14);
    }
  });

  /** A window with no cap beside it reads as "all of it", which is not true. */
  it("says the catch-up is capped as well as bounded by date", () => {
    expect(src("components/marketing/plan-comparison.tsx")).toContain("CATCH_UP_CAP");
  });

  it("makes no claim about a screen that does not exist", () => {
    // The audit_log table is written but has no customer-facing view, so it
    // cannot be sold as a feature.
    for (const plan of Object.values(PLANS)) {
      for (const feature of plan.features) {
        expect(feature.toLowerCase(), plan.id).not.toContain("audit log");
      }
    }
  });

  /** Every template ships to every plan, so none of them is a paid feature. */
  it("does not sell folder templates as a plan difference", () => {
    for (const plan of Object.values(PLANS)) {
      for (const feature of plan.features) {
        expect(feature.toLowerCase(), plan.id).not.toContain("template");
      }
    }
  });

  it("states each allowance once per card rather than twice", () => {
    for (const plan of Object.values(PLANS)) {
      for (const feature of plan.features) {
        expect(feature, plan.id).not.toMatch(/\d[\d,]*\s*emails/i);
      }
    }
  });

  it("answers the questions that decide a purchase", () => {
    const faq = src("components/marketing/faq.tsx");
    for (const question of [
      "What counts as an email sorted?",
      "Do rules and remembered senders count?",
      "Do the setup scan, retries and undo count?",
      "What happens when I reach my allowance?",
      "When does the allowance renew?",
      "Will I ever be charged extra automatically?",
    ]) {
      expect(faq, question).toContain(question);
    }
  });

  it("says plainly that going over never costs money", () => {
    expect(src("components/marketing/faq.tsx")).toMatch(/no overage billing/i);
    expect(src("components/settings/billing-settings.tsx")).toMatch(
      /no automatic overage charges/i,
    );
  });
});

describe("the dashboard against the source of truth", () => {
  it("shows the same limit the sorter would stop at", () => {
    // The meter takes its numbers from quotaFor, which is what admission uses.
    for (const plan of SELF_SERVE_PLANS) {
      const quota = quotaFor({ plan, emailsSortedInPeriod: 10, seats: 3 });
      const definition = PLANS[plan];
      const expected = definition.perSeat
        ? definition.limits.emailsPerPeriod! * 3
        : definition.limits.emailsPerPeriod!;
      expect(quota.limit, plan).toBe(expected);
    }
  });

  it("words the paused state the same everywhere it appears", () => {
    const paid = exhaustedMessage(quotaFor({ plan: "pro", emailsSortedInPeriod: 3_000 }));
    expect(paid).toMatch(/sorting will resume when your allowance renews/i);
    const settings = src("components/settings/billing-settings.tsx");
    // Imported rather than retyped, so the two cannot drift.
    expect(settings).toContain("exhaustedMessage(quota)");
  });

  it("names the counted unit as emails, not AI requests", () => {
    const settings = src("components/settings/billing-settings.tsx");
    expect(settings).toContain("Emails sorted");
    // The conversational allowance is a different thing and is named for what
    // it is, rather than sharing a word with the sorting allowance.
    expect(settings).toContain("Ask Mailsort messages");
    expect(src("components/marketing/plan-comparison.tsx")).not.toContain('label: "AI requests"');
  });
});
