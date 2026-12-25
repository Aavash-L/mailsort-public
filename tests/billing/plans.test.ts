import { describe, expect, it } from "vitest";
import {
  PAID_PLANS,
  SELF_SERVE_PLANS,
  PLANS,
  annualSavingPercent,
  displayMonthlyCents,
  planFor,
  quotaFor,
} from "@/lib/billing/plans";
import type { BillingPlan } from "@/lib/db/types";

describe("plan definitions", () => {
  it("covers the plans in the brief, plus a company tier", () => {
    expect(Object.keys(PLANS).sort()).toEqual([
      "creator", "enterprise", "free", "pro", "team",
    ]);
  });

  /**
   * Enterprise carries a DPA, an SLA and a security review. None of that
   * survives being clicked through, so it must not look buyable.
   */
  it("keeps enterprise out of self-serve checkout", () => {
    expect(SELF_SERVE_PLANS).not.toContain("enterprise");
    expect(PLANS.enterprise.contactOnly).toBe(true);
    expect(PLANS.enterprise.monthlyCents).toBeNull();
    expect(PLANS.enterprise.annualCents).toBeNull();
  });

  it("gives enterprise everything Team has and more", () => {
    expect(PLANS.enterprise.limits.sharedMailboxes).toBe(true);
    expect(PLANS.enterprise.limits.orgRules).toBe(true);
    expect(PLANS.enterprise.limits.emailsPerPeriod).toBeNull();
    // Both are effectively uncapped; what separates them is the agreement.
    expect(PLANS.enterprise.limits.mailboxes).toBeGreaterThanOrEqual(
      PLANS.team.limits.mailboxes,
    );
  });

  /**
   * A monthly free allowance is not a trial, it is a free product: it refills
   * every month, so a light mailbox never has a reason to pay.
   */
  it("makes the free allowance one-time rather than monthly", () => {
    expect(PLANS.free.limits.emailsLifetime).toBe(100);
    expect(PLANS.free.limits.emailsPerPeriod).toBeNull();
    for (const plan of PAID_PLANS) {
      // Paid allowances refill with the billing period; none of them is a
      // trial, so none carries a lifetime cap.
      expect(PLANS[plan].limits.emailsLifetime).toBeNull();
    }
  });

  /**
   * Every self-serve plan states a number. An uncapped plan cannot be priced
   * honestly against a bill that scales with use, and "unlimited" is a claim
   * the sorter would have to keep on somebody else's busiest month.
   */
  it("gives every self-serve paid plan a stated allowance", () => {
    expect(PLANS.pro.limits.emailsPerPeriod).toBe(3_000);
    expect(PLANS.creator.limits.emailsPerPeriod).toBe(8_000);
    // Per seat, pooled: see quotaFor.
    expect(PLANS.team.limits.emailsPerPeriod).toBe(5_000);
    // Enterprise is negotiated, so its ceiling is part of the agreement.
    expect(PLANS.enterprise.limits.emailsPerPeriod).toBeNull();
  });

  it("never claims unlimited sorting anywhere a customer can read it", () => {
    for (const plan of Object.values(PLANS)) {
      for (const feature of plan.features) {
        expect(feature.toLowerCase(), plan.id).not.toContain("unlimited sorting");
      }
    }
  });

  /**
   * The rule is that free reaches back less far than anything paid, not that
   * paid plans all reach the same distance — Creator buys a longer one. The
   * exact numbers are a product decision and live in PLANS; what must hold is
   * the ordering, and that no plan is left without a window at all.
   */
  it("gives free a shorter catch-up and a folder ceiling", () => {
    expect(PLANS.free.limits.backfillWindowDays).toBe(7);
    expect(PLANS.free.limits.maxFolders).toBe(3);
    for (const plan of PAID_PLANS) {
      expect(
        PLANS[plan].limits.backfillWindowDays,
        plan,
      ).toBeGreaterThan(PLANS.free.limits.backfillWindowDays);
      expect(PLANS[plan].limits.maxFolders).toBeNull();
    }
  });

  it("reserves shared mailboxes and org rules for Team and above", () => {
    for (const plan of ["free", "pro", "creator"] as BillingPlan[]) {
      expect(PLANS[plan].limits.sharedMailboxes).toBe(false);
      expect(PLANS[plan].limits.orgRules).toBe(false);
    }
    for (const plan of ["team", "enterprise"] as BillingPlan[]) {
      expect(PLANS[plan].limits.sharedMailboxes).toBe(true);
      expect(PLANS[plan].limits.orgRules).toBe(true);
    }
  });

  it("prices Team per seat and the rest flat", () => {
    expect(PLANS.team.perSeat).toBe(true);
    expect(PLANS.pro.perSeat).toBe(false);
    expect(PLANS.creator.perSeat).toBe(false);
  });

  it("gives every paid plan a price and the free plan none", () => {
    expect(PLANS.free.monthlyCents).toBeNull();
    expect(PLANS.free.annualCents).toBeNull();
    for (const plan of SELF_SERVE_PLANS) {
      expect(PLANS[plan].monthlyCents).toBeGreaterThan(0);
      expect(PLANS[plan].annualCents).toBeGreaterThan(0);
    }
  });

  /** Paying up front should always be cheaper, or the toggle is a lie. */
  it("makes annual cheaper than twelve months of monthly", () => {
    for (const plan of SELF_SERVE_PLANS) {
      const definition = PLANS[plan];
      expect(definition.annualCents!).toBeLessThan(definition.monthlyCents! * 12);
      expect(annualSavingPercent(definition)).toBeGreaterThanOrEqual(15);
    }
  });

  it("quotes annual prices per month, so the cards compare like with like", () => {
    expect(displayMonthlyCents(PLANS.pro, "monthly")).toBe(PLANS.pro.monthlyCents);
    expect(displayMonthlyCents(PLANS.pro, "annual")).toBe(
      Math.round(PLANS.pro.annualCents! / 12),
    );
    expect(displayMonthlyCents(PLANS.free, "annual")).toBeNull();
  });

  it("charges more per seat for a team than for one person's Pro", () => {
    // A seat buys shared mailboxes, org rules, roles and the audit log.
    expect(PLANS.team.monthlyCents!).toBeGreaterThan(PLANS.pro.monthlyCents!);
  });

  it("starts paid plans at the price the product is positioned on", () => {
    expect(PLANS.pro.monthlyCents).toBe(999);
  });

  it("lets mailbox allowances grow with the plan", () => {
    expect(PLANS.free.limits.mailboxes).toBeLessThan(PLANS.pro.limits.mailboxes);
    expect(PLANS.pro.limits.mailboxes).toBeLessThan(PLANS.creator.limits.mailboxes);
    expect(PLANS.creator.limits.mailboxes).toBeLessThan(PLANS.team.limits.mailboxes);
  });

  it("treats an unknown or missing plan as free rather than throwing", () => {
    expect(planFor(null).id).toBe("free");
    expect(planFor(undefined).id).toBe("free");
    expect(planFor("nonsense" as BillingPlan).id).toBe("free");
  });
});

describe("quotaFor", () => {
  it("counts down the free allowance against the lifetime total", () => {
    expect(
      quotaFor({ plan: "free", emailsSortedInPeriod: 0, emailsSortedLifetime: 40 }),
    ).toMatchObject({
      limit: 100, used: 40, remaining: 60, exhausted: false, kind: "lifetime",
    });
  });

  it("marks the allowance exhausted exactly at the limit", () => {
    expect(
      quotaFor({ plan: "free", emailsSortedInPeriod: 0, emailsSortedLifetime: 100 })
        .exhausted,
    ).toBe(true);
  });

  /** A month rolling over must not hand back a spent trial. */
  it("ignores the monthly counter resetting", () => {
    const quota = quotaFor({
      plan: "free",
      emailsSortedInPeriod: 0,
      emailsSortedLifetime: 100,
    });
    expect(quota.exhausted).toBe(true);
    expect(quota.kind).toBe("lifetime");
  });

  /** Overshooting must not produce a negative allowance the sorter misreads. */
  it("never reports a negative remaining", () => {
    const quota = quotaFor({
      plan: "free",
      emailsSortedInPeriod: 0,
      emailsSortedLifetime: 500,
    });
    expect(quota.remaining).toBe(0);
    expect(quota.exhausted).toBe(true);
  });

  it("never exhausts a negotiated plan", () => {
    const quota = quotaFor({ plan: "enterprise", emailsSortedInPeriod: 1_000_000 });
    expect(quota.limit).toBeNull();
    expect(quota.remaining).toBeNull();
    expect(quota.exhausted).toBe(false);
    expect(quota.kind).toBe("unlimited");
  });

  it("stops a paid plan at its stated allowance", () => {
    expect(quotaFor({ plan: "pro", emailsSortedInPeriod: 2_999 })).toMatchObject({
      limit: 3_000,
      remaining: 1,
      exhausted: false,
    });
    expect(quotaFor({ plan: "pro", emailsSortedInPeriod: 3_000 })).toMatchObject({
      remaining: 0,
      exhausted: true,
    });
    // Past the line — a seat change or a downgrade can land here — reads as
    // spent rather than as negative allowance.
    expect(quotaFor({ plan: "pro", emailsSortedInPeriod: 3_001 })).toMatchObject({
      remaining: 0,
      exhausted: true,
    });
  });

  it("pools the Team allowance across paid seats", () => {
    expect(quotaFor({ plan: "team", emailsSortedInPeriod: 0, seats: 1 }).limit).toBe(5_000);
    expect(quotaFor({ plan: "team", emailsSortedInPeriod: 0, seats: 4 }).limit).toBe(20_000);
    // One busy mailbox may spend more than its share; the pool is the point.
    expect(
      quotaFor({ plan: "team", emailsSortedInPeriod: 19_999, seats: 4 }),
    ).toMatchObject({ remaining: 1, exhausted: false });
    // Seats never divide the allowance below one seat's worth.
    expect(quotaFor({ plan: "team", emailsSortedInPeriod: 0, seats: 0 }).limit).toBe(5_000);
  });

  it("ignores seats on a plan that is not sold by the seat", () => {
    expect(quotaFor({ plan: "pro", emailsSortedInPeriod: 0, seats: 10 }).limit).toBe(3_000);
  });

  it("reports a fresh free account as unused", () => {
    expect(
      quotaFor({ plan: "free", emailsSortedInPeriod: 0, emailsSortedLifetime: 0 }),
    ).toMatchObject({ used: 0, remaining: 100, exhausted: false });
  });
});
