import "server-only";

import Stripe from "stripe";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { publicEnv } from "@/lib/env";
import { recordAudit } from "@/lib/audit";
import { PLANS, planFor, priceIdFor, quotaFor } from "./plans";
import type { BillingInterval, QuotaState } from "./plans";
import type { Billing, BillingPlan, Org } from "@/lib/db/types";

/**
 * Stripe is optional, like the mail providers: a deployment with no keys still
 * runs, everyone is on the free plan, and the paywall says so honestly rather
 * than the app failing to boot.
 */
const stripeSchema = z.object({
  STRIPE_SECRET_KEY: z.string().startsWith("sk_"),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_"),
});

let cached: Stripe | null = null;

export function isBillingConfigured(): boolean {
  return stripeSchema.safeParse(process.env).success;
}

export function stripe(): Stripe {
  if (!isBillingConfigured()) {
    throw new Error(
      "Billing is not configured. Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.",
    );
  }
  if (!cached) {
    cached = new Stripe(process.env.STRIPE_SECRET_KEY!, {
      // Pinned deliberately: an API version change should be a decision.
      apiVersion: "2026-08-26.dahlia",
      // Not optional on Workers, and the failure is silent. The bundler
      // resolves stripe's `node` build, whose default client is node:https
      // with a custom Agent and a `socket`/`secureConnect` handshake to
      // decide when to write the body. workerd's node:https shim never emits
      // that event, so the body is never written, the request never ends, and
      // the promise never settles: checkout hung until Cloudflare killed it
      // and the browser saw a button that greyed out forever. Measured in
      // workerd: node client times out, fetch client answers in 375ms.
      httpClient: Stripe.createFetchHttpClient(),
    });
  }
  return cached;
}

export function webhookSecret(): string {
  return process.env.STRIPE_WEBHOOK_SECRET!;
}

export async function billingFor(orgId: string): Promise<Billing | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("billing")
    .select("*")
    .eq("org_id", orgId)
    .maybeSingle<Billing>();
  return data;
}

/**
 * The billing row with its allowance window rolled over if it has ended.
 *
 * The window follows the subscription, not the calendar: somebody who
 * subscribes on the 9th gets their refill on the 9th. Only an org without a
 * live Stripe period — free, or a plan granted by hand — falls back to the
 * calendar month.
 *
 * Rolling over lazily, on read, means there is no cron to forget and no
 * window where a user is wrongly blocked. Every per-period counter resets
 * together, including units held for work that never finished; a counter
 * that misses this is one that never refills, and the user finds out by
 * being locked out forever.
 *
 * Lifetime counters are deliberately untouched: a lifetime allowance that
 * refills monthly is just a monthly allowance.
 */
export async function currentBilling(orgId: string): Promise<Billing | null> {
  const billing = await billingFor(orgId);
  if (!billing) return null;

  const window = allowanceWindow(billing);
  if (!hasEnded(window, billing)) return billing;

  const rolled = {
    usage_period_start: window.start.toISOString(),
    usage_period_end: window.end?.toISOString() ?? null,
    emails_sorted_in_period: 0,
    ai_requests_in_period: 0,
    // Holds belong to the period that took them; carrying them across would
    // quietly shrink the new allowance.
    reserved_units: 0,
  };
  await createAdminSupabase().from("billing").update(rolled).eq("org_id", orgId);
  return { ...billing, ...rolled };
}

export interface AllowanceWindow {
  start: Date;
  /** Null when the window is a calendar month with no subscription behind it. */
  end: Date | null;
  /** Where the dates came from, for wording the renewal date honestly. */
  source: "subscription" | "calendar";
}

/**
 * When the current allowance started and when it refills. Exported because
 * the dashboard has to show the same date the sorter enforces.
 */
export function allowanceWindow(
  billing: Pick<Billing, "plan" | "status" | "current_period_start" | "current_period_end" | "usage_period_start">,
  now = new Date(),
): AllowanceWindow {
  const start = billing.current_period_start ? new Date(billing.current_period_start) : null;
  const end = billing.current_period_end ? new Date(billing.current_period_end) : null;

  // A granted plan has no Stripe period, and a cancelled subscription's dates
  // stop moving; both belong on the calendar.
  const live = billing.status !== "manual_grant" && end !== null && end.getTime() > now.getTime();
  if (live && start) return { start, end, source: "subscription" };

  return { start: startOfMonth(now), end: startOfNextMonth(now), source: "calendar" };
}

function hasEnded(
  window: AllowanceWindow,
  billing: Pick<Billing, "usage_period_start">,
  now = new Date(),
): boolean {
  const current = new Date(billing.usage_period_start);
  if (window.source === "subscription") {
    // The subscription rolled if its period now starts after the window we
    // have been counting against.
    return window.start.getTime() > current.getTime();
  }
  return monthsSince(current, now) >= 1;
}

/** Usage is counted per billing period; see currentBilling for the rollover. */
export async function quotaForOrg(orgId: string): Promise<QuotaState> {
  const billing = await currentBilling(orgId);
  return quotaFor({
    plan: billing?.plan ?? "free",
    emailsSortedInPeriod: billing?.emails_sorted_in_period ?? 0,
    emailsSortedLifetime: billing?.emails_sorted_lifetime ?? 0,
    seats: billing?.seats ?? 1,
  });
}

export async function createCheckoutSession(params: {
  orgId: string;
  plan: BillingPlan;
  userEmail: string;
  seats?: number;
  interval?: BillingInterval;
}): Promise<{ url: string } | { error: string }> {
  const interval = params.interval ?? "monthly";
  const priceId = priceIdFor(params.plan, interval);
  if (!priceId) {
    return {
      error:
        `No Stripe price is configured for the ${params.plan} plan ` +
        `(${interval}). Set STRIPE_PRICE_${params.plan.toUpperCase()}` +
        `${interval === "annual" ? "_ANNUAL" : ""}.`,
    };
  }

  const db = createAdminSupabase();
  const billing = await billingFor(params.orgId);
  const definition = planFor(params.plan);
  const base = publicEnv.appUrl.replace(/\/$/, "");

  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    customer: billing?.stripe_customer_id ?? undefined,
    customer_email: billing?.stripe_customer_id ? undefined : params.userEmail,
    line_items: [
      {
        price: priceId,
        quantity: definition.perSeat ? Math.max(1, params.seats ?? 1) : 1,
      },
    ],
    success_url: `${base}/app/settings/billing?checkout=success`,
    cancel_url: `${base}/app/settings/billing?checkout=cancelled`,
    // The org, not the user: a subscription belongs to the workspace, and the
    // person who paid may not be the one who stays.
    client_reference_id: params.orgId,
    subscription_data: {
      metadata: { org_id: params.orgId, plan: params.plan, interval },
    },
    metadata: { org_id: params.orgId, plan: params.plan, interval },
    allow_promotion_codes: true,
  });

  if (!session.url) return { error: "Stripe did not return a checkout URL" };

  await db
    .from("billing")
    .update({ stripe_price_id: priceId })
    .eq("org_id", params.orgId);

  return { url: session.url };
}

/**
 * Moves an existing subscription onto another plan, up or down.
 *
 * Deliberately not a second checkout. Checkout creates a *new* subscription,
 * so sending an existing subscriber through it bills them twice and leaves two
 * live subscriptions on one customer — the kind of bug you hear about from the
 * person it happened to. Stripe prorates the difference on the existing
 * subscription instead: an upgrade charges the balance now, a downgrade lands
 * as credit against the next invoice.
 */
export async function changeSubscriptionPlan(params: {
  orgId: string;
  plan: BillingPlan;
  seats?: number;
  interval?: BillingInterval;
}): Promise<{ plan: BillingPlan } | { error: string }> {
  const interval = params.interval ?? "monthly";
  const priceId = priceIdFor(params.plan, interval);
  if (!priceId) {
    return { error: `No Stripe price is configured for ${params.plan}.` };
  }

  const billing = await billingFor(params.orgId);
  if (!billing?.stripe_subscription_id) {
    return { error: "There is no subscription to change yet" };
  }

  const existing = await stripe().subscriptions.retrieve(
    billing.stripe_subscription_id,
  );
  const item = existing.items.data[0];
  if (!item) return { error: "That subscription has nothing to change" };

  // A subscription Stripe has finished with cannot be moved — updating it
  // fails, and reporting success would tell someone they had upgraded while
  // nothing was charged and nothing changed. They need a fresh checkout.
  if (existing.status === "canceled" || existing.status === "incomplete_expired") {
    return {
      error:
        "That subscription has ended, so there is nothing to move. Choose a plan to start a new one.",
    };
  }

  const definition = planFor(params.plan);
  const quantity = definition.perSeat ? Math.max(1, params.seats ?? 1) : 1;

  // Same price *and* same seat count is the only real no-op. Comparing the
  // price alone silently swallowed "put my team on five seats".
  if (item.price.id === priceId && (item.quantity ?? 1) === quantity) {
    return { plan: params.plan };
  }

  const updated = await stripe().subscriptions.update(existing.id, {
    items: [
      { id: item.id, price: priceId, quantity },
    ],
    proration_behavior: "create_prorations",
    // syncSubscription reads the plan back off the subscription, and the
    // webhook that follows this call reads the same field. Both have to see
    // the new plan or the change silently reverts on the next event.
    metadata: { ...existing.metadata, org_id: params.orgId, plan: params.plan, interval },
    // Switching plan should not resurrect a subscription they cancelled.
    cancel_at_period_end: existing.cancel_at_period_end,
  });

  // Apply it now rather than waiting on the webhook: the user is watching the
  // page they clicked from, and a plan that updates "in a moment" reads as a
  // payment that did not work.
  await syncSubscription(updated);

  return { plan: params.plan };
}

export async function createPortalSession(
  orgId: string,
): Promise<{ url: string } | { error: string }> {
  const billing = await billingFor(orgId);
  if (!billing?.stripe_customer_id) {
    return { error: "There is no subscription to manage yet" };
  }

  const session = await stripe().billingPortal.sessions.create({
    customer: billing.stripe_customer_id,
    return_url: `${publicEnv.appUrl.replace(/\/$/, "")}/app/settings/billing`,
  });

  return { url: session.url };
}

/** Statuses Stripe does not move away from. */
const TERMINAL = new Set(["canceled", "incomplete_expired"]);

/**
 * What a subscription's status buys, written down because "are they still a
 * customer?" is answered in several places and must be answered the same way.
 *
 *   active, trialing  — the plan they pay for.
 *   past_due          — the plan, still. A card that failed on Monday is
 *                       usually fixed by Wednesday, and pausing somebody's
 *                       mail sorting over a retryable payment is a bad trade.
 *                       Stripe moves them to canceled or unpaid when it gives
 *                       up, and that is when the plan goes.
 *   unpaid, canceled, incomplete, incomplete_expired — free. No entitlement.
 *
 * A cancellation scheduled for the end of the period is not this: Stripe
 * keeps the status active until the period ends, so they keep the plan they
 * paid for until the day it lapses.
 */
const ENTITLED = new Set(["active", "trialing", "past_due"]);

/**
 * Applies whatever Stripe now says is true. Written to be idempotent and
 * order-independent: webhooks arrive out of order and get redelivered, so the
 * subscription object is the source of truth rather than the event that
 * carried it.
 */
export async function syncSubscription(
  subscription: Stripe.Subscription,
): Promise<void> {
  const db = createAdminSupabase();
  const orgId = subscription.metadata?.org_id;
  if (!orgId) {
    console.warn("[stripe] subscription with no org_id", subscription.id);
    return;
  }

  const entitled = ENTITLED.has(subscription.status);

  const plan = planFromSubscription(subscription);
  const item = subscription.items.data[0];

  // Stripe redelivers, and redelivery is not ordered. A retry of an older
  // "active" snapshot arriving after a cancellation would put the org back on
  // a paid plan it no longer has, and nothing would ever correct it — there
  // is no further event coming. An ended subscription is terminal, so once we
  // have recorded that, a stale active snapshot for the same subscription is
  // ignored.
  const current = await billingFor(orgId);
  const settled =
    current?.stripe_subscription_id === subscription.id &&
    TERMINAL.has(current.status) &&
    !TERMINAL.has(subscription.status);
  if (settled) {
    console.warn(
      "[stripe] ignoring a stale snapshot for an ended subscription",
      subscription.id,
      `${subscription.status} arrived after ${current!.status}`,
    );
    return;
  }

  const { error } = await db
    .from("billing")
    .update({
      plan: entitled ? plan : "free",
      stripe_customer_id:
        typeof subscription.customer === "string"
          ? subscription.customer
          : subscription.customer.id,
      stripe_subscription_id: subscription.id,
      stripe_price_id: item?.price.id ?? null,
      status: subscription.status,
      seats: item?.quantity ?? 1,
      cancel_at_period_end: subscription.cancel_at_period_end,
      current_period_start: toIso(item?.current_period_start),
      current_period_end: toIso(item?.current_period_end),
    })
    .eq("org_id", orgId);

  // Throwing makes the webhook answer 500 so Stripe retries. Swallowing it
  // acknowledged a payment we never recorded: the customer is charged, the
  // plan never changes, and no event is ever coming back to fix it.
  if (error) {
    throw new Error(`could not record subscription ${subscription.id}: ${error.message}`);
  }

  await recordAudit({
    orgId,
    actorType: "system",
    action: entitled ? "billing.subscription_active" : "billing.subscription_ended",
    targetType: "subscription",
    targetId: subscription.id,
    metadata: { plan, status: subscription.status },
  });
}

/** A new period means a fresh allowance. */
/**
 * A new period, a fresh allowance.
 *
 * Every per-period counter moves together, holds included: a unit reserved
 * for work that never finished belongs to the period that took it, and
 * carrying it over would quietly shrink the new allowance. Lifetime counters
 * are untouched, or the free trial would refill.
 *
 * Returns whether sorting had been paused, so the caller can decide whether
 * there is anything to catch up on.
 */
export async function resetUsage(orgId: string): Promise<{ wasExhausted: boolean }> {
  const db = createAdminSupabase();
  const before = await billingFor(orgId);
  const quota = before
    ? quotaFor({
        plan: before.plan,
        emailsSortedInPeriod: before.emails_sorted_in_period,
        emailsSortedLifetime: before.emails_sorted_lifetime,
        seats: before.seats,
      })
    : null;

  const window = before ? allowanceWindow(before) : null;
  await db
    .from("billing")
    .update({
      usage_period_start: (window?.start ?? new Date()).toISOString(),
      usage_period_end: window?.end?.toISOString() ?? null,
      emails_sorted_in_period: 0,
      ai_requests_in_period: 0,
      reserved_units: 0,
    })
    .eq("org_id", orgId);

  return { wasExhausted: quota?.exhausted ?? false };
}

export async function orgForCustomer(customerId: string): Promise<Org | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("billing")
    .select("org_id, orgs!inner(*)")
    .eq("stripe_customer_id", customerId)
    .maybeSingle<{ org_id: string; orgs: Org }>();
  return data?.orgs ?? null;
}

function planFromSubscription(subscription: Stripe.Subscription): BillingPlan {
  const fromMetadata = subscription.metadata?.plan as BillingPlan | undefined;
  if (fromMetadata && fromMetadata in PLANS) return fromMetadata;

  // Fall back to matching the price, in case the subscription was created or
  // changed from the Stripe dashboard rather than by our checkout.
  const priceId = subscription.items.data[0]?.price.id;
  for (const plan of Object.keys(PLANS) as BillingPlan[]) {
    if (!priceId) break;
    if (priceIdFor(plan, "monthly") === priceId) return plan;
    if (priceIdFor(plan, "annual") === priceId) return plan;
  }
  return "pro";
}

function toIso(seconds: number | null | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

function startOfMonth(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

function startOfNextMonth(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
}

function monthsSince(date: Date, now = new Date()): number {
  return (
    (now.getFullYear() - date.getFullYear()) * 12 +
    (now.getMonth() - date.getMonth())
  );
}
