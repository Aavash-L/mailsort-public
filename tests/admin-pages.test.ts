import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The admin pages are gated on an address list and show money. These pin the
 * things that would be quietly wrong rather than visibly broken.
 */
const read = (p: string) => readFileSync(path.resolve(__dirname, "../src", p), "utf8");

const ops = read("app/admin/page.tsx");
const sales = read("app/admin/sales/page.tsx");
const chart = read("components/admin/bar-chart.tsx");
const grant = read("components/admin/grant-plan.tsx");

describe("admin gating", () => {
  it("answers 404 to everyone else, on every admin page", () => {
    for (const [name, source] of [["operations", ops], ["sales", sales]] as const) {
      expect(source, name).toContain("isAdminAddress");
      expect(source, name).toContain("isVerified");
      expect(source, name).toMatch(/notFound\(\)/);
      // A redirect would admit the page exists.
      expect(source, name).not.toMatch(/redirect\("\/sign-in"\)/);
    }
  });

  it("keeps admin pages out of search engines", () => {
    for (const source of [ops, sales]) {
      expect(source).toMatch(/robots: \{ index: false/);
    }
  });
});

describe("the sales page", () => {
  it("takes money from Stripe, never from our own billing rows", () => {
    expect(sales).toContain("stripeSnapshot");
    // A granted plan sets billing.plan without a charge, so counting rows as
    // revenue would invent income.
    expect(sales).toMatch(/granted plan is not revenue/i);
  });

  it("counts only Mailsort's own customers and prices, not the shared account's", () => {
    const metrics = readFileSync(
      path.resolve(__dirname, "../src/lib/admin/metrics.ts"),
      "utf8",
    );
    expect(metrics).toContain("stripe_customer_id");
    expect(metrics).toContain("mailsortPriceIds");
    // A global invoice list would report another product's revenue as ours.
    expect(metrics).not.toMatch(/invoices\.list\(\{\s*status/);
    expect(sales).toMatch(/only Mailsort/);
  });

  it("says plainly when no card has ever been charged", () => {
    expect(sales).toMatch(/No card has ever been charged/);
  });

  it("draws one measure per chart, never two scales on one axis", () => {
    // Two <BarChart> calls rather than one chart with two series.
    expect(sales.match(/<BarChart/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(chart).toMatch(/Single series only/);
  });
});

describe("the charts", () => {
  it("use theme tokens, so dark mode and the brand follow automatically", () => {
    expect(chart).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(chart).toMatch(/fill-chart-1|bg-chart-1/);
  });

  it("carry the numbers as text as well as bars", () => {
    expect(chart).toContain("<table");
    expect(chart).toContain("<title>");
  });
});

describe("AI spend", () => {
  const metrics = readFileSync(path.resolve(__dirname, "../src/lib/admin/metrics.ts"), "utf8");

  it("is an estimate from our counters, and says so", () => {
    expect(metrics).toContain("CLASSIFICATION_COST_CENTS");
    expect(sales).toMatch(/Estimated from our own counters/);
  });

  it("never claims to know the credit balance, which no endpoint exposes", () => {
    expect(sales).toMatch(/never a remaining balance|credits left cannot be shown/);
    // The prose may explain the absence; what must not exist is a field
    // pretending to hold it.
    expect(metrics).not.toMatch(/creditsRemaining|credits_remaining|balanceCents|creditBalance/);
  });
});

describe("the members list", () => {
  const members = readFileSync(path.resolve(__dirname, "../src/components/admin/members.tsx"), "utf8");
  const metrics = readFileSync(path.resolve(__dirname, "../src/lib/admin/metrics.ts"), "utf8");

  it("puts broken mailboxes above working ones", () => {
    expect(members).toMatch(/ORDER: MemberStatus\[\] = \["needs_reauth"/);
  });

  it("does not claim to know somebody has signed out", () => {
    // A session is a cookie in a browser; the server sees sign-ins only.
    expect(metrics).toMatch(/last sign-in/i);
    expect(members).toMatch(/last sign-in/i);
    expect(members).not.toMatch(/Signed out/);
  });

  it("stays read-only, so nobody's sorting is changed without them asking", () => {
    expect(members).not.toContain("fetch(");
    expect(members).not.toContain("use client");
  });
});

describe("granting a plan", () => {
  it("searches the people we have rather than relying on recall", () => {
    expect(grant).toMatch(/person\.email\.toLowerCase\(\)\.includes\(needle\)/);
    expect(grant).toMatch(/person\.name/);
    expect(grant).toMatch(/person\.orgName/);
  });

  it("still accepts an address typed in full", () => {
    expect(grant).toMatch(/const target = email \|\|/);
    expect(grant).toContain("email: target");
  });

  it("shows the plan someone is already on, so a grant is not applied twice", () => {
    expect(grant).toMatch(/PLANS\[person\.plan\]\.name/);
    expect(grant).toMatch(/granted/);
  });
});
