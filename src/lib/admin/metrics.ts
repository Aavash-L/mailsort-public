import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { isBillingConfigured, stripe } from "@/lib/billing/stripe";
import { PAID_PLANS, PLANS, priceIdFor } from "@/lib/billing/plans";
import type { BillingPlan } from "@/lib/db/types";

/**
 * The numbers behind /admin/sales.
 *
 * Two sources, kept apart on purpose. Stripe is the truth about money — what
 * was actually collected and what renews — and the database is the truth
 * about people: who signed up, who connected a mailbox, who finished setup.
 * Mixing them would invent revenue from a row that was never charged.
 */

export interface DayPoint {
  /** ISO date, YYYY-MM-DD. */
  day: string;
  value: number;
}

export interface MonthPoint {
  /** YYYY-MM. */
  month: string;
  value: number;
}

export interface FunnelStep {
  label: string;
  value: number;
  /** What this step means, in one line. */
  note: string;
}

export interface SalesMetrics {
  days: number;
  signups: DayPoint[];
  filed: DayPoint[];
  funnel: FunnelStep[];
  plans: Array<{ plan: BillingPlan; count: number; granted: number }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

/** An entry for every day in the window, so a quiet day is a gap, not a skip. */
function series(rows: Array<{ created_at: string }>, days: number, from: number): DayPoint[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    counts.set(new Date(from + i * DAY_MS).toISOString().slice(0, 10), 0);
  }
  for (const row of rows) {
    const key = dayKey(row.created_at);
    if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([day, value]) => ({ day, value }));
}

export async function salesMetrics(days = 30, now = Date.now()): Promise<SalesMetrics> {
  const db = createAdminSupabase();
  const from = new Date(now - (days - 1) * DAY_MS).setUTCHours(0, 0, 0, 0);
  const since = new Date(from).toISOString();

  const [users, decisions, mailboxes, billing, memberships] = await Promise.all([
    db
      .from("users")
      .select("id,created_at")
      .gte("created_at", since)
      .returns<Array<{ id: string; created_at: string }>>()
      .then((r) => r.data ?? []),
    db
      .from("email_decisions")
      .select("id,created_at")
      .eq("status", "applied")
      .gte("created_at", since)
      .limit(20_000)
      .returns<Array<{ id: string; created_at: string }>>()
      .then((r) => r.data ?? []),
    db
      .from("mailboxes")
      .select("id,user_id,org_id,onboarding_state,status")
      .returns<
        Array<{
          id: string;
          user_id: string | null;
          org_id: string;
          onboarding_state: string;
          status: string;
        }>
      >()
      .then((r) => r.data ?? []),
    db
      .from("billing")
      .select("org_id,plan,status,seats")
      .returns<Array<{ org_id: string; plan: BillingPlan; status: string; seats: number }>>()
      .then((r) => r.data ?? []),
    db
      .from("users")
      .select("id", { count: "exact", head: true })
      .then((r) => r.count ?? 0),
  ]);

  const live = mailboxes.filter((m) => m.status !== "disconnected");
  const orgsWithMailbox = new Set(live.map((m) => m.org_id));
  const orgsReady = new Set(live.filter((m) => m.onboarding_state === "ready").map((m) => m.org_id));
  const paid = billing.filter((b) => b.plan !== "free");

  const byPlan = new Map<BillingPlan, { count: number; granted: number }>();
  for (const row of billing) {
    const entry = byPlan.get(row.plan) ?? { count: 0, granted: 0 };
    entry.count++;
    if (row.status === "manual_grant") entry.granted++;
    byPlan.set(row.plan, entry);
  }

  return {
    days,
    signups: series(users, days, from),
    filed: series(decisions, days, from),
    funnel: [
      { label: "Accounts", value: memberships, note: "People who have ever signed up" },
      {
        label: "Connected a mailbox",
        value: orgsWithMailbox.size,
        note: "Workspaces with a mailbox that is not disconnected",
      },
      {
        label: "Finished setup",
        value: orgsReady.size,
        note: "Approved a folder plan, so mail is actually being filed",
      },
      { label: "Paying", value: paid.length, note: "Workspaces above Free, grants included" },
    ],
    plans: (Object.keys(PLANS) as BillingPlan[])
      .map((plan) => ({ plan, ...(byPlan.get(plan) ?? { count: 0, granted: 0 }) }))
      .filter((row) => row.count > 0),
  };
}

/**
 * What one request to the model costs us, measured rather than guessed:
 * $0.00106 per classification (Haiku, 774-token prompt, no cache — the
 * prompt is below Haiku's 2048-token cache minimum) and $0.00515 per
 * conversational request (Sonnet: the setup chat and rule editing).
 * Re-measure if the prompts change materially.
 */
export const CLASSIFICATION_COST_CENTS = 0.106;
export const CONVERSATION_COST_CENTS = 0.515;

export interface AiSpend {
  /** AI-decided messages in the window; rules and the sender cache are free. */
  classifications30d: number;
  classificationsAllTime: number;
  /** Setup chats and rule edits. The counters carry no timestamps. */
  conversationsAllTime: number;
  cents30d: number;
  centsAllTime: number;
}

/**
 * An estimate from our own counters, not from Anthropic: the API reports
 * usage and cost for an organisation, but nothing exposes a remaining
 * credit balance, so a "credits left" figure would be invented.
 */
export async function aiSpend(days = 30, now = Date.now()): Promise<AiSpend> {
  const db = createAdminSupabase();
  const since = new Date(now - days * DAY_MS).toISOString();

  const [recent, allTime, billing] = await Promise.all([
    db
      .from("email_decisions")
      .select("id", { count: "exact", head: true })
      .eq("source", "ai")
      .gte("created_at", since)
      .then((r) => r.count ?? 0),
    db
      .from("email_decisions")
      .select("id", { count: "exact", head: true })
      .eq("source", "ai")
      .then((r) => r.count ?? 0),
    db
      .from("billing")
      .select("ai_requests_lifetime")
      .returns<Array<{ ai_requests_lifetime: number }>>()
      .then((r) => r.data ?? []),
  ]);

  const conversations = billing.reduce((sum, row) => sum + (row.ai_requests_lifetime ?? 0), 0);

  return {
    classifications30d: recent,
    classificationsAllTime: allTime,
    conversationsAllTime: conversations,
    cents30d: recent * CLASSIFICATION_COST_CENTS,
    centsAllTime: allTime * CLASSIFICATION_COST_CENTS + conversations * CONVERSATION_COST_CENTS,
  };
}

export interface StripeSnapshot {
  configured: boolean;
  ok: boolean;
  /** Why the numbers are missing, when they are. */
  detail: string | null;
  mrrCents: number;
  activeSubscriptions: number;
  collectedCents: number;
  revenue: MonthPoint[];
}

/**
 * What Stripe says, narrowed to Mailsort.
 *
 * The Stripe account is shared with other products, so "all paid invoices"
 * would report someone else's revenue as ours. Two filters, both required:
 * the customer must be one Mailsort created (its id is in our billing table)
 * and, when price ids are configured, the line must be one of our prices.
 * Anything that fails either test is somebody else's money.
 */
export async function stripeSnapshot(months = 12, now = Date.now()): Promise<StripeSnapshot> {
  const empty = {
    mrrCents: 0,
    activeSubscriptions: 0,
    collectedCents: 0,
    revenue: monthsBack(months, now).map((month) => ({ month, value: 0 })),
  };
  if (!isBillingConfigured()) {
    return { configured: false, ok: false, detail: "Stripe keys are not set", ...empty };
  }

  const db = createAdminSupabase();
  const { data: rows } = await db
    .from("billing")
    .select("stripe_customer_id")
    .not("stripe_customer_id", "is", null)
    .returns<Array<{ stripe_customer_id: string | null }>>();

  const customers = [...new Set((rows ?? []).map((r) => r.stripe_customer_id).filter((id): id is string => Boolean(id)))];
  if (customers.length === 0) {
    return {
      configured: true,
      ok: true,
      detail: "No Mailsort workspace has a Stripe customer yet",
      ...empty,
    };
  }

  const ourPrices = mailsortPriceIds();
  const isOurs = (priceId: string | null | undefined) =>
    ourPrices.size === 0 || (priceId != null && ourPrices.has(priceId));

  try {
    const client = stripe();
    const from = Math.floor(
      new Date(new Date(now).setUTCMonth(new Date(now).getUTCMonth() - months + 1)).setUTCDate(1) / 1000,
    );

    // Per customer rather than one global list: another product's invoices
    // would otherwise fill the page limit and hide ours.
    const capped = customers.slice(0, 50);
    const perCustomer = await Promise.all(
      capped.map(async (customer) => ({
        subscriptions: (
          await client.subscriptions.list({
            customer,
            status: "active",
            limit: 100,
            expand: ["data.items.data.price"],
          })
        ).data,
        invoices: (
          await client.invoices.list({ customer, status: "paid", limit: 100, created: { gte: from } })
        ).data,
      })),
    );

    let mrrCents = 0;
    let activeSubscriptions = 0;
    let collectedCents = 0;
    const byMonth = new Map(monthsBack(months, now).map((month) => [month, 0]));

    for (const { subscriptions, invoices } of perCustomer) {
      for (const subscription of subscriptions) {
        const items = subscription.items.data.filter((item) => isOurs(item.price.id));
        if (items.length === 0) continue;
        activeSubscriptions++;
        for (const item of items) {
          mrrCents += monthlyCents(item.price.unit_amount ?? 0, item.price.recurring?.interval) * (item.quantity ?? 1);
        }
      }

      for (const invoice of invoices) {
        const lines = invoice.lines?.data ?? [];
        const ours = lines.filter((line) => isOurs(priceIdOf(line.pricing?.price_details?.price)));
        // No line detail (a one-off or an old invoice): fall back to the
        // whole invoice, which is safe because the customer is already ours.
        const amount = lines.length === 0
          ? (invoice.amount_paid ?? 0)
          : ours.reduce((sum, line) => sum + (line.amount ?? 0), 0);
        if (amount === 0) continue;

        collectedCents += amount;
        const month = new Date((invoice.created ?? 0) * 1000).toISOString().slice(0, 7);
        if (byMonth.has(month)) byMonth.set(month, (byMonth.get(month) ?? 0) + amount);
      }
    }

    return {
      configured: true,
      ok: true,
      detail:
        customers.length > capped.length
          ? `Showing the first ${capped.length} of ${customers.length} customers`
          : null,
      mrrCents: Math.round(mrrCents),
      activeSubscriptions,
      collectedCents,
      revenue: [...byMonth.entries()].map(([month, value]) => ({ month, value })),
    };
  } catch (error) {
    return {
      configured: true,
      ok: false,
      detail: error instanceof Error ? error.message : "Stripe did not answer",
      ...empty,
    };
  }
}

/** Every price id this deployment sells, across plans and both intervals. */
export function mailsortPriceIds(): Set<string> {
  const ids = new Set<string>();
  for (const plan of PAID_PLANS) {
    for (const interval of ["monthly", "annual"] as const) {
      const id = priceIdFor(plan, interval);
      if (id) ids.add(id);
    }
  }
  return ids;
}

/** Stripe hands back either the id or the expanded price object. */
function priceIdOf(price: string | { id: string } | undefined): string | undefined {
  return typeof price === "string" ? price : price?.id;
}

function monthlyCents(amount: number, interval: string | undefined): number {
  if (interval === "year") return amount / 12;
  if (interval === "week") return (amount * 52) / 12;
  if (interval === "day") return (amount * 365) / 12;
  return amount;
}

function monthsBack(count: number, now: number): string[] {
  const out: string[] = [];
  const cursor = new Date(now);
  cursor.setUTCDate(1);
  cursor.setUTCMonth(cursor.getUTCMonth() - (count - 1));
  for (let i = 0; i < count; i++) {
    out.push(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out;
}

/**
 * What a member is doing right now, in the only terms the data supports.
 * "Signed out" is not a thing a server can see — a session is a cookie in
 * somebody's browser — so dormancy is reported as the last sign-in instead,
 * which is a fact.
 */
export type MemberStatus =
  | "sorting"
  | "paused"
  | "needs_reauth"
  | "setup"
  | "no_mailbox";

export const MEMBER_STATUS_LABELS: Record<MemberStatus, string> = {
  sorting: "Sorting",
  paused: "Paused",
  needs_reauth: "Needs reconnecting",
  setup: "Setup unfinished",
  no_mailbox: "No mailbox",
};

export interface Person {
  userId: string;
  email: string;
  name: string | null;
  orgName: string | null;
  plan: BillingPlan;
  /** True when the plan was given rather than paid for. */
  granted: boolean;
  mailboxes: number;
  status: MemberStatus;
  /** Last sign-in, or null if they have never signed in since it was tracked. */
  lastSeen: string | null;
  joined: string;
}

/**
 * Everyone with an account, for the grant box's search. Typing an address
 * from memory is how a plan lands on the wrong workspace.
 */
export async function listPeople(limit = 500): Promise<Person[]> {
  const db = createAdminSupabase();

  const [users, memberships, billing, mailboxes, signIns] = await Promise.all([
    db
      .from("users")
      .select("id,email,full_name,created_at")
      .order("created_at", { ascending: false })
      .limit(limit)
      .returns<Array<{ id: string; email: string; full_name: string | null; created_at: string }>>()
      .then((r) => r.data ?? []),
    db
      .from("memberships")
      .select("user_id,org_id,role,orgs!inner(id,name)")
      .returns<Array<{ user_id: string; org_id: string; role: string; orgs: { id: string; name: string } }>>()
      .then((r) => r.data ?? []),
    db
      .from("billing")
      .select("org_id,plan,status")
      .returns<Array<{ org_id: string; plan: BillingPlan; status: string }>>()
      .then((r) => r.data ?? []),
    db
      .from("mailboxes")
      .select("id,org_id,status,sort_enabled,onboarding_state")
      .returns<
        Array<{
          id: string;
          org_id: string;
          status: string;
          sort_enabled: boolean;
          onboarding_state: string;
        }>
      >()
      .then((r) => r.data ?? []),
    lastSignIns(db),
  ]);

  const planFor = new Map(billing.map((b) => [b.org_id, b]));
  const boxesFor = new Map<string, typeof mailboxes>();
  for (const mailbox of mailboxes) {
    if (mailbox.status === "disconnected") continue;
    boxesFor.set(mailbox.org_id, [...(boxesFor.get(mailbox.org_id) ?? []), mailbox]);
  }
  // Their first workspace, which is the one a grant lands on.
  const orgFor = new Map<string, { id: string; name: string }>();
  for (const membership of memberships) {
    if (!orgFor.has(membership.user_id)) orgFor.set(membership.user_id, membership.orgs);
  }

  return users.map((user) => {
    const org = orgFor.get(user.id);
    const plan = org ? planFor.get(org.id) : undefined;
    const boxes = org ? (boxesFor.get(org.id) ?? []) : [];
    return {
      userId: user.id,
      email: user.email,
      name: user.full_name,
      orgName: org?.name ?? null,
      plan: plan?.plan ?? "free",
      granted: plan?.status === "manual_grant",
      mailboxes: boxes.length,
      status: statusOf(boxes),
      lastSeen: signIns.get(user.id) ?? null,
      joined: user.created_at,
    };
  });
}

/** Worst news first: a broken mailbox matters more than a sorting one. */
function statusOf(
  boxes: Array<{ status: string; sort_enabled: boolean; onboarding_state: string }>,
): MemberStatus {
  if (boxes.length === 0) return "no_mailbox";
  if (boxes.some((b) => b.status === "needs_reauth")) return "needs_reauth";
  if (boxes.some((b) => b.status === "active" && b.sort_enabled && b.onboarding_state === "ready")) {
    return "sorting";
  }
  if (boxes.some((b) => b.onboarding_state !== "ready")) return "setup";
  return "paused";
}

/**
 * Last sign-in comes from Supabase Auth, not our own users table, which does
 * not track it. A failure here costs a column, not the page.
 */
async function lastSignIns(
  db: ReturnType<typeof createAdminSupabase>,
): Promise<Map<string, string | null>> {
  try {
    const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error || !data) return new Map();
    return new Map(data.users.map((user) => [user.id, user.last_sign_in_at ?? null]));
  } catch {
    return new Map();
  }
}
