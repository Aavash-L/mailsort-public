import { describe, expect, it, vi, beforeEach } from "vitest";
import { chargeSummary, formatCents, PLANS } from "@/lib/billing/plans";

/**
 * Granting a plan by hand, and the annual price never hiding what it costs.
 */

describe("what the card is actually charged", () => {
  it("quotes annual per month but keeps the lump sum to hand", () => {
    const monthly = chargeSummary(PLANS.pro, "monthly");
    const annual = chargeSummary(PLANS.pro, "annual");

    expect(monthly).toEqual({ totalCents: 999, cadence: "month", seats: 1 });
    expect(annual).toEqual({ totalCents: 9_900, cadence: "year", seats: 1 });
    // The headline says $8/mo; the real charge is one payment of $99.
    expect(formatCents(annual!.totalCents)).toBe("$99");
  });

  it("multiplies a per-seat plan by the seats", () => {
    const annual = chargeSummary(PLANS.team, "annual", 4);
    expect(annual).toEqual({ totalCents: 14_900 * 4, cadence: "year", seats: 4 });
    expect(formatCents(annual!.totalCents)).toBe("$596");
  });

  it("ignores seats on a plan that is not per-seat", () => {
    expect(chargeSummary(PLANS.creator, "annual", 9)?.totalCents).toBe(19_900);
  });

  it("has nothing to charge on free or enterprise", () => {
    expect(chargeSummary(PLANS.free, "annual")).toBeNull();
    expect(chargeSummary(PLANS.enterprise, "monthly")).toBeNull();
  });

  it("drops a trailing .00 but keeps real cents", () => {
    expect(formatCents(9_900)).toBe("$99");
    expect(formatCents(825)).toBe("$8.25");
  });
});

// --- grants ---------------------------------------------------------------

let userRow: { id: string } | null = { id: "friend" };
let billingRow: Record<string, unknown> | null = { stripe_subscription_id: null, status: "active", plan: "free" };
const updates: Record<string, unknown>[] = [];
const audits: Record<string, unknown>[] = [];

vi.mock("@/lib/audit", () => ({
  recordAudit: async (entry: Record<string, unknown>) => {
    audits.push(entry);
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from(table: string) {
      // A query builder only needs to chain and then answer. Written out
      // rather than proxied so an unexpected property reads as undefined
      // instead of quietly becoming a function.
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        update: (values: Record<string, unknown>) => {
          updates.push({ table, ...values });
          return { eq: async () => ({ error: null }) };
        },
        maybeSingle: async () => ({
          data:
            table === "users"
              ? userRow
              : table === "memberships"
                ? {
                    org_id: "org-1",
                    orgs: { id: "org-1", name: "Friend", is_personal: true },
                  }
                : billingRow,
        }),
      };
      return builder;
    },
  }),
}));

const { grantPlan } = await import("@/lib/billing/grant");

beforeEach(() => {
  updates.length = 0;
  audits.length = 0;
  userRow = { id: "friend" };
  billingRow = { stripe_subscription_id: null, status: "active", plan: "free" };
});

describe("granting a plan", () => {
  it("marks it as a grant, not a subscription", async () => {
    const result = await grantPlan({
      email: "  Friend@Example.com ",
      plan: "creator",
      actorUserId: "me",
    });

    expect(result).toMatchObject({ email: "friend@example.com", plan: "creator" });
    expect(updates[0]).toMatchObject({
      plan: "creator",
      status: "manual_grant",
      // No renewal to promise, so no date to invent.
      current_period_end: null,
    });
    expect(audits[0]).toMatchObject({ action: "billing.plan_granted" });
  });

  it("refuses to sit on top of a live Stripe subscription", async () => {
    billingRow = { stripe_subscription_id: "sub_live", status: "active", plan: "pro" };

    const result = await grantPlan({
      email: "friend@example.com",
      plan: "team",
      actorUserId: "me",
    });

    // The next webhook would overwrite it, so the grant would silently vanish.
    expect(result).toMatchObject({ error: expect.stringContaining("live Stripe subscription") });
    expect(updates).toHaveLength(0);
  });

  it("says so when nobody has that address", async () => {
    userRow = null;

    const result = await grantPlan({
      email: "nobody@example.com",
      plan: "pro",
      actorUserId: "me",
    });

    expect(result).toMatchObject({ error: expect.stringContaining("signed up") });
    expect(updates).toHaveLength(0);
  });

  it("takes a grant back by putting them on free", async () => {
    billingRow = { stripe_subscription_id: null, status: "manual_grant", plan: "team" };

    await grantPlan({ email: "friend@example.com", plan: "free", actorUserId: "me" });

    expect(updates[0]).toMatchObject({ plan: "free", status: "active" });
    expect(audits[0]).toMatchObject({ action: "billing.grant_revoked" });
  });
});

/**
 * Prices are shown to the cent. Rounding $9.99 up to $10 on a card and then
 * charging $9.99 is a small lie that is very easy to reintroduce with a
 * .toFixed(0), so the rule is checked rather than remembered.
 */
describe("prices are never rounded to whole dollars", () => {
  const files = [
    "src/app/page.tsx",
    "src/components/settings/billing-settings.tsx",
    "src/components/marketing/plan-comparison.tsx",
    "src/components/marketing/teams-explainer.tsx",
    "src/components/marketing/pricing.tsx",
  ];

  for (const file of files) {
    it(`${file} shows exact amounts`, async () => {
      const { readFileSync } = await import("node:fs");
      const path = await import("node:path");
      const source = readFileSync(
        path.resolve(__dirname, "../..", file),
        "utf8",
      );
      expect(source).not.toMatch(/toFixed\(0\)/);
    });
  }

  it("still drops a meaningless .00", () => {
    expect(formatCents(9_900)).toBe("$99");
    expect(formatCents(999)).toBe("$9.99");
    expect(formatCents(1_499)).toBe("$14.99");
    // $99/yr is $8.25 a month exactly; $149/yr is not a round number at all.
    expect(formatCents(825)).toBe("$8.25");
    expect(formatCents(Math.round(14_900 / 12))).toBe("$12.42");
  });
});
