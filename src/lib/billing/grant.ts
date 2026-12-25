import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { PLANS } from "./plans";
import type { BillingPlan } from "@/lib/db/types";

/**
 * Giving someone a plan without charging them.
 *
 * Friends testing, a refund that would be more trouble than the money, a
 * customer owed something. The alternative is editing the billing table by
 * hand, which is how you end up with a plan nobody can explain and no record
 * of who granted it.
 *
 * `manual_grant` is a real status the rest of the app already understands: the
 * billing page stops promising a renewal date it does not have, and the portal
 * button hides rather than offering to manage a subscription that was never
 * created.
 */

export const GRANTABLE: BillingPlan[] = ["free", "pro", "creator", "team"];

export interface GrantResult {
  email: string;
  orgName: string;
  plan: BillingPlan;
}

export async function grantPlan(params: {
  email: string;
  plan: BillingPlan;
  seats?: number;
  actorUserId: string;
}): Promise<GrantResult | { error: string }> {
  if (!GRANTABLE.includes(params.plan)) {
    return { error: `${params.plan} cannot be granted by hand.` };
  }

  const db = createAdminSupabase();
  const email = params.email.trim().toLowerCase();

  const { data: user } = await db
    .from("users")
    .select("id")
    .eq("email", email)
    .maybeSingle<{ id: string }>();

  if (!user) {
    return {
      error: `Nobody has signed up with ${email} yet. They need an account first — the plan attaches to their workspace, not to an invitation.`,
    };
  }

  // Their own workspace, not a team they happen to belong to. Granting Pro to
  // someone's employer because they were a member there would be a surprise
  // for everyone involved.
  const { data: membership } = await db
    .from("memberships")
    .select("org_id, orgs!inner(id,name,is_personal)")
    .eq("user_id", user.id)
    .eq("role", "owner")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<{ org_id: string; orgs: { id: string; name: string; is_personal: boolean } }>();

  if (!membership) {
    return { error: `${email} does not own a workspace to grant.` };
  }

  const { data: billing } = await db
    .from("billing")
    .select("stripe_subscription_id, status, plan")
    .eq("org_id", membership.org_id)
    .maybeSingle<{ stripe_subscription_id: string | null; status: string; plan: BillingPlan }>();

  // A grant on top of a live subscription would put the app and Stripe into
  // permanent disagreement: we would say Creator, Stripe would keep charging
  // for Pro, and the next webhook would quietly undo the grant.
  if (billing?.stripe_subscription_id && billing.status !== "canceled") {
    return {
      error: `${email} has a live Stripe subscription. Change it in Stripe, or cancel it first — a grant on top of it would be overwritten by the next webhook.`,
    };
  }

  const seats = PLANS[params.plan].perSeat ? Math.max(1, params.seats ?? 1) : 1;
  const revoking = params.plan === "free";

  const { error } = await db
    .from("billing")
    .update({
      plan: params.plan,
      seats,
      status: revoking ? "active" : "manual_grant",
      cancel_at_period_end: false,
      current_period_start: null,
      current_period_end: null,
    })
    .eq("org_id", membership.org_id);

  if (error) return { error: error.message };

  await recordAudit({
    orgId: membership.org_id,
    actorType: "user",
    actorUserId: params.actorUserId,
    action: revoking ? "billing.grant_revoked" : "billing.plan_granted",
    targetType: "org",
    targetId: membership.org_id,
    metadata: { email, plan: params.plan, seats, previous: billing?.plan ?? "free" },
  });

  return { email, orgName: membership.orgs.name, plan: params.plan };
}

export interface GrantedOrg {
  orgId: string;
  orgName: string;
  plan: BillingPlan;
  seats: number;
}

/** Everyone currently on a granted plan, so grants do not get forgotten. */
export async function listGrants(): Promise<GrantedOrg[]> {
  const { data } = await createAdminSupabase()
    .from("billing")
    .select("org_id, plan, seats, orgs!inner(name)")
    .eq("status", "manual_grant")
    .returns<Array<{ org_id: string; plan: BillingPlan; seats: number; orgs: { name: string } }>>();

  return (data ?? []).map((row) => ({
    orgId: row.org_id,
    orgName: row.orgs.name,
    plan: row.plan,
    seats: row.seats,
  }));
}
