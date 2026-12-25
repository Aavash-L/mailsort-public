import type { BillingPlan } from "@/lib/db/types";

/**
 * What each plan buys, as data rather than scattered conditionals, so the
 * paywall, the settings page and the sorter cannot drift apart.
 *
 * On the numbers: sorting one email costs well under a tenth of a cent —
 * rules and the sender cache keep roughly two thirds of messages away from the
 * model entirely, and the folder list sits behind a prompt cache. A heavy
 * mailbox runs to a few cents a month. These prices are set against what the
 * thing is worth, not what it costs, and deliberately below the inbox-tool
 * norm: this does one job, so it should not be priced like a mail client.
 */

export type BillingInterval = "monthly" | "annual";

export interface PlanDefinition {
  id: BillingPlan;
  name: string;
  blurb: string;
  /** Cents per month. Null for free. */
  monthlyCents: number | null;
  /** Cents per year. Two months free, the usual fair trade for committing. */
  annualCents: number | null;
  perSeat: boolean;
  /**
   * Priced per agreement rather than by checkout. These plans carry
   * obligations — SSO, an audit export, an SLA — that are signed for, not
   * clicked through.
   */
  contactOnly?: boolean;
  limits: {
    /** Messages sorted per billing period. null means no cap. */
    emailsPerPeriod: number | null;
    /**
     * A one-time allowance that never refills. This is what makes Free a
     * trial rather than a free product: a monthly allowance refills, so a
     * light mailbox never has a reason to pay.
     */
    emailsLifetime: number | null;
    /** How far back the catch-up reaches. */
    backfillWindowDays: number;
    /** Cap on folders in the approved plan. null means no cap. */
    maxFolders: number | null;
    /**
     * Conversational model calls — onboarding chat, and telling the rule
     * editor what to change. Measured at roughly half a cent each, so these
     * numbers are a worst-case spend of a few dollars against a plan that
     * charges more than that. Typical use is a small fraction of them.
     *
     * Lifetime for free, matching the email allowance: it never refills.
     */
    aiRequestsPerPeriod: number | null;
    aiRequestsLifetime: number | null;
    mailboxes: number;
    sharedMailboxes: boolean;
    orgRules: boolean;
    teamMembers: number;
  };
  features: string[];
}

/**
 * How far back each plan's catch-up reaches, in days.
 *
 * Hoisted out of the plan bodies because the feature lists below are public
 * copy: written inline, a window could be raised in `limits` and left stale
 * in the sentence describing it, which is the pricing table telling people
 * something untrue. Interpolating the same constant makes that impossible.
 */
const WINDOW = {
  free: 7,
  pro: 14,
  creator: 14,
  team: 14,
  enterprise: 14,
} as const;

/**
 * The most one catch-up will ever file, however long the window is. Stated
 * wherever the window is, because "14 days" on its own reads as a promise to
 * file all fourteen days of a very busy mailbox, and this is the cap that
 * makes that untrue. Mirrors BACKFILL_MAX_MESSAGES.
 */
export const CATCH_UP_CAP = 2_000;

export const PLANS: Record<BillingPlan, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    blurb: "Enough to watch it sort your real mail.",
    monthlyCents: null,
    annualCents: null,
    perSeat: false,
    limits: {
      emailsPerPeriod: null,
      // Once, not monthly. Enough to watch it sort your own mail and judge
      // whether the judgement is any good.
      emailsLifetime: 100,
      backfillWindowDays: WINDOW.free,
      maxFolders: 3,
      aiRequestsPerPeriod: null,
      aiRequestsLifetime: 75,
      mailboxes: 1,
      sharedMailboxes: false,
      orgRules: false,
      teamMembers: 1,
    },
    features: [
      "One mailbox",
      "Up to three folders",
      `Catch-up over the last ${WINDOW.free} days`,
    ],
  },

  pro: {
    id: "pro",
    name: "Pro",
    blurb: "Keep your everyday email organized.",
    monthlyCents: 999,
    annualCents: 9_900,
    perSeat: false,
    limits: {
      emailsPerPeriod: 3_000,
      emailsLifetime: null,
      backfillWindowDays: WINDOW.pro,
      maxFolders: null,
      aiRequestsPerPeriod: 300,
      aiRequestsLifetime: null,
      mailboxes: 3,
      sharedMailboxes: false,
      orgRules: false,
      teamMembers: 1,
    },
    features: [
      "Rules you edit in plain English",
      "Learns every time you move a message",
      `Catch-up over the last ${WINDOW.pro} days`,
    ],
  },

  creator: {
    id: "creator",
    // Displayed as Plus. The id stays `creator` so existing subscriptions,
    // Stripe price ids and granted plans keep working untouched.
    name: "Plus",
    blurb: "More room for busy inboxes.",
    monthlyCents: 1_999,
    annualCents: 19_900,
    perSeat: false,
    limits: {
      emailsPerPeriod: 8_000,
      emailsLifetime: null,
      backfillWindowDays: WINDOW.creator,
      maxFolders: null,
      aiRequestsPerPeriod: 750,
      aiRequestsLifetime: null,
      mailboxes: 5,
      sharedMailboxes: false,
      orgRules: false,
      teamMembers: 1,
    },
    features: [
      "Everything in Pro",
      "Room for five mailboxes, not three",
      "A larger assistant allowance",
    ],
  },

  team: {
    id: "team",
    name: "Team",
    blurb: "Sorting for your whole team.",
    monthlyCents: 1_499,
    annualCents: 14_900,
    perSeat: true,
    limits: {
      /** Per paid seat, pooled across the workspace. See quotaFor. */
      emailsPerPeriod: 5_000,
      emailsLifetime: null,
      backfillWindowDays: WINDOW.team,
      maxFolders: null,
      aiRequestsPerPeriod: 300,
      aiRequestsLifetime: null,
      // No cap worth enforcing: the pooled allowance is what bounds the cost,
      // and a team that connects ten mailboxes still sorts 5,000 a seat.
      mailboxes: 10_000,
      sharedMailboxes: true,
      orgRules: true,
      teamMembers: 100,
    },
    features: [
      "Shared mailboxes like info@ and billing@",
      "Rules that apply across the team",
      "Owner, admin and member roles",
    ],
  },

  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    blurb: "For companies with a security review and a procurement team.",
    // Priced per agreement: seat count, region and SLA all move the number.
    monthlyCents: null,
    annualCents: null,
    perSeat: true,
    contactOnly: true,
    limits: {
      emailsPerPeriod: null,
      emailsLifetime: null,
      backfillWindowDays: WINDOW.enterprise,
      maxFolders: null,
      aiRequestsPerPeriod: null,
      aiRequestsLifetime: null,
      mailboxes: 10_000,
      sharedMailboxes: true,
      orgRules: true,
      teamMembers: 10_000,
    },
    /**
     * Written as what a quote covers, not as a feature list.
     *
     * SAML SSO, SCIM and an audit-log export do not exist in the product
     * today — the only audit trail is a table with no screen in front of it.
     * Listing them as included would be selling software that has not been
     * written; naming them as things the agreement settles is true, and is
     * what a contact-only plan is actually for.
     */
    features: [
      "Everything in Team, with limits set by agreement",
      "A signed DPA and your security review",
      "Data region, retention and an uptime commitment",
      "A named contact for support and escalation",
      "Tell us what your review requires and we will scope it",
    ],
  },
};

/** Plans a customer can buy without talking to anyone. */
export const SELF_SERVE_PLANS: BillingPlan[] = ["pro", "creator", "team"];

/** Every plan that costs money, including the ones that need a conversation. */
export const PAID_PLANS: BillingPlan[] = [...SELF_SERVE_PLANS, "enterprise"];

export function planFor(plan: BillingPlan | null | undefined): PlanDefinition {
  return PLANS[plan ?? "free"] ?? PLANS.free;
}

export function priceCents(
  plan: PlanDefinition,
  interval: BillingInterval,
): number | null {
  return interval === "annual" ? plan.annualCents : plan.monthlyCents;
}

/** `$99`, or `$8.25` — trailing `.00` on a round price reads like a typo. */
export function formatCents(cents: number): string {
  return cents % 100 === 0
    ? `$${cents / 100}`
    : `$${(cents / 100).toFixed(2)}`;
}

/**
 * What actually leaves their account, and how often.
 *
 * Annual plans are quoted per month because everyone quotes them per month —
 * and that is exactly where it is easiest to mislead someone, because the
 * money goes in a single lump. Both numbers are returned together so no
 * caller can show the flattering one without having the real one to hand.
 */
export function chargeSummary(
  plan: PlanDefinition,
  interval: BillingInterval,
  seats = 1,
): { totalCents: number; cadence: "month" | "year"; seats: number } | null {
  const cents = priceCents(plan, interval);
  if (cents === null) return null;
  const count = plan.perSeat ? Math.max(1, seats) : 1;
  return {
    totalCents: cents * count,
    cadence: interval === "annual" ? "year" : "month",
    seats: count,
  };
}

/** What to show on a card: annual prices are quoted per month. */
export function displayMonthlyCents(
  plan: PlanDefinition,
  interval: BillingInterval,
): number | null {
  if (interval === "monthly") return plan.monthlyCents;
  return plan.annualCents === null ? null : Math.round(plan.annualCents / 12);
}

export function annualSavingPercent(plan: PlanDefinition): number {
  if (!plan.monthlyCents || !plan.annualCents) return 0;
  const full = plan.monthlyCents * 12;
  return Math.round(((full - plan.annualCents) / full) * 100);
}

export interface QuotaState {
  plan: BillingPlan;
  used: number;
  limit: number | null;
  remaining: number | null;
  exhausted: boolean;
  /** Which allowance is binding, so the UI can word it correctly. */
  kind: "lifetime" | "monthly" | "unlimited";
}

/**
 * The one place a plan's allowance is decided. Everything — the sorter's
 * admission check, the meter on the dashboard, the paywall — reads this, so
 * the number a customer is stopped at is the number they were shown.
 */
export function quotaFor(params: {
  plan: BillingPlan;
  emailsSortedInPeriod: number;
  emailsSortedLifetime?: number;
  /** Paid seats. Team pools its allowance across them; others ignore it. */
  seats?: number;
}): QuotaState {
  const plan = planFor(params.plan);
  const limits = plan.limits;
  // A pooled allowance: five seats buy five times the mail, shared, rather
  // than five separate buckets nobody can lend from.
  const seatMultiplier = plan.perSeat ? Math.max(1, params.seats ?? 1) : 1;

  // A lifetime allowance binds first: it never refills, so once it is spent
  // no month rolling over brings it back.
  if (limits.emailsLifetime !== null) {
    const used = params.emailsSortedLifetime ?? params.emailsSortedInPeriod;
    const remaining = Math.max(0, limits.emailsLifetime - used);
    return {
      plan: params.plan,
      used,
      limit: limits.emailsLifetime,
      remaining,
      exhausted: remaining === 0,
      kind: "lifetime",
    };
  }

  if (limits.emailsPerPeriod === null) {
    return {
      plan: params.plan,
      used: params.emailsSortedInPeriod,
      limit: null,
      remaining: null,
      exhausted: false,
      kind: "unlimited",
    };
  }

  const perPeriod = limits.emailsPerPeriod * seatMultiplier;
  const remaining = Math.max(0, perPeriod - params.emailsSortedInPeriod);
  return {
    plan: params.plan,
    used: params.emailsSortedInPeriod,
    // The pooled figure, not the per-seat one: this is what the customer is
    // measured against and what the meter must show.
    limit: perPeriod,
    remaining,
    exhausted: remaining === 0,
    kind: "monthly",
  };
}

/** How far back a plan's catch-up reaches. */
export function backfillWindowDays(plan: BillingPlan | null | undefined): number {
  return planFor(plan).limits.backfillWindowDays;
}

/** null when the plan sets no ceiling. */
/**
 * The conversational-AI allowance, in the same shape as the email quota so
 * the billing page can render either without knowing which it has.
 */
export function aiQuotaFor(params: {
  plan: BillingPlan;
  requestsInPeriod: number;
  requestsLifetime?: number;
  /** Paid seats. The Team card promises an allowance *per seat*. */
  seats?: number;
}): QuotaState {
  const definition = planFor(params.plan);
  const limits = definition.limits;
  // A five-person Team paying for five seats was capped at one seat's worth,
  // which is not what the card says and not what they bought.
  const seats = definition.perSeat ? Math.max(1, params.seats ?? 1) : 1;

  if (limits.aiRequestsLifetime !== null) {
    const used = params.requestsLifetime ?? params.requestsInPeriod;
    const remaining = Math.max(0, limits.aiRequestsLifetime - used);
    return {
      plan: params.plan,
      used,
      limit: limits.aiRequestsLifetime,
      remaining,
      exhausted: remaining === 0,
      kind: "lifetime",
    };
  }

  const perPeriod =
    limits.aiRequestsPerPeriod === null
      ? null
      : limits.aiRequestsPerPeriod * seats;

  if (perPeriod === null) {
    return {
      plan: params.plan,
      used: params.requestsInPeriod,
      limit: null,
      remaining: null,
      exhausted: false,
      kind: "unlimited",
    };
  }

  const remaining = Math.max(0, perPeriod - params.requestsInPeriod);
  return {
    plan: params.plan,
    used: params.requestsInPeriod,
    limit: perPeriod,
    remaining,
    exhausted: remaining === 0,
    kind: "monthly",
  };
}

export function maxFolders(plan: BillingPlan | null | undefined): number | null {
  return planFor(plan).limits.maxFolders;
}

/**
 * Stripe price ids live in env so one build serves every environment.
 * STRIPE_PRICE_PRO / STRIPE_PRICE_PRO_ANNUAL, and so on.
 */
export function priceIdFor(
  plan: BillingPlan,
  interval: BillingInterval = "monthly",
): string | undefined {
  const suffix = interval === "annual" ? "_ANNUAL" : "";
  return process.env[`STRIPE_PRICE_${plan.toUpperCase()}${suffix}`];
}

/**
 * What to say when there is no allowance left. One place, so the email, the
 * dashboard and the mailbox page cannot word it differently — and no
 * "unlimited" anywhere near it.
 */
export function exhaustedMessage(quota: QuotaState): string {
  if (quota.kind === "lifetime") {
    return (
      `Your free trial of ${quota.limit} sorted emails is complete. ` +
      "New mail is staying in your inbox, and nothing already filed has moved. " +
      "A paid plan starts sorting again."
    );
  }
  return (
    "You've reached your sorting allowance. Sorting will resume when your " +
    "allowance renews, or you can upgrade."
  );
}
