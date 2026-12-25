import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { planFor } from "./plans";
import { billingFor } from "./stripe";
import type { BillingPlan } from "@/lib/db/types";

/**
 * One place that answers "is this allowed on their plan".
 *
 * Every limit is checked against the database at the moment of the action,
 * not against a cached count: a plan downgrade, a second browser tab or a
 * half-finished OAuth flow all make a remembered number wrong.
 */

export interface LimitVerdict {
  allowed: boolean;
  /** Shown to the user, so it says what to do rather than just "no". */
  reason?: string;
  plan: BillingPlan;
}

function allow(plan: BillingPlan): LimitVerdict {
  return { allowed: true, plan };
}

function deny(plan: BillingPlan, reason: string): LimitVerdict {
  return { allowed: false, plan, reason };
}

async function planOf(orgId: string): Promise<BillingPlan> {
  return (await billingFor(orgId))?.plan ?? "free";
}

/**
 * How many people the org has actually paid for.
 *
 * On a per-seat plan the paid seat count *is* the limit; the number in the
 * plan definition is only the ceiling of what may be bought. Reading the
 * ceiling instead of the seats meant one paid Team seat let ninety-nine more
 * people in free, which is the whole per-seat plan not being charged for.
 */
async function seatCapFor(orgId: string, plan: BillingPlan): Promise<number> {
  const definition = planFor(plan);
  const ceiling = definition.limits.teamMembers;
  if (!definition.perSeat) return ceiling;

  const seats = (await billingFor(orgId))?.seats ?? 1;
  return Math.min(ceiling, Math.max(1, seats));
}

/** Can this org connect another mailbox? */
export async function canConnectMailbox(params: {
  orgId: string;
  kind?: "personal" | "shared";
}): Promise<LimitVerdict> {
  const plan = await planOf(params.orgId);
  const limits = planFor(plan).limits;
  const db = createAdminSupabase();

  if (params.kind === "shared" && !limits.sharedMailboxes) {
    return deny(
      plan,
      "Shared mailboxes like info@ and billing@ are on the Team plan.",
    );
  }

  const { count } = await db
    .from("mailboxes")
    .select("id", { count: "exact", head: true })
    .eq("org_id", params.orgId)
    // A disconnected mailbox is not occupying a slot.
    .neq("status", "disconnected");

  const connected = count ?? 0;
  if (connected >= limits.mailboxes) {
    return deny(
      plan,
      limits.mailboxes === 1
        ? "The free plan covers one mailbox. Upgrade to connect another."
        : `Your plan covers ${limits.mailboxes} mailboxes, and you have ${connected}.`,
    );
  }

  return allow(plan);
}

/** Can this org add another person? */
export async function canAddMember(orgId: string): Promise<LimitVerdict> {
  const plan = await planOf(orgId);
  const limits = planFor(plan).limits;
  const db = createAdminSupabase();

  if (limits.teamMembers <= 1) {
    return deny(
      plan,
      "Working with other people is on the Team plan.",
    );
  }

  const cap = await seatCapFor(orgId, plan);

  // Pending invitations count: otherwise ten invitations get sent and the
  // eleventh person to accept is the one who gets turned away.
  const [{ count: members }, { count: invites }] = await Promise.all([
    db
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId),
    db
      .from("invitations")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("status", "pending"),
  ]);

  const taken = (members ?? 0) + (invites ?? 0);
  if (taken >= cap) {
    return deny(
      plan,
      `Your plan covers ${cap} ${cap === 1 ? "seat" : "seats"}, counting pending invitations. Add a seat to invite someone else.`,
    );
  }

  return allow(plan);
}

/**
 * Can this mailbox hold another sorting folder?
 *
 * Counts what the plan is actually selling — the folders we sort into. The
 * provider's own folders and the review folder are not part of the deal, so
 * they do not count against it.
 */
export async function canCreateFolder(params: {
  orgId: string;
  mailboxId: string;
}): Promise<LimitVerdict> {
  const plan = await planOf(params.orgId);
  const ceiling = planFor(plan).limits.maxFolders;
  if (ceiling == null) return allow(plan);

  const db = createAdminSupabase();
  const { count } = await db
    .from("folders")
    .select("id", { count: "exact", head: true })
    .eq("mailbox_id", params.mailboxId)
    // A folder deleted in the mail client keeps its row so old decisions
    // still read, but it is not one of theirs any more. Counting it would
    // spend a Free plan's three folders on folders that no longer exist,
    // permanently, with no way to free them.
    .eq("is_active", true)
    .in("kind", ["managed", "user"]);

  const used = count ?? 0;
  if (used >= ceiling) {
    return deny(
      plan,
      `Your plan covers ${ceiling} folder${ceiling === 1 ? "" : "s"}, and you ` +
        `have ${used}. Remove one, or upgrade for as many as you like.`,
    );
  }
  return allow(plan);
}

/** Can this org write a rule that applies to everyone? */
export async function canCreateOrgRule(orgId: string): Promise<LimitVerdict> {
  const plan = await planOf(orgId);
  if (!planFor(plan).limits.orgRules) {
    return deny(
      plan,
      "Rules that apply across a whole team are on the Team plan.",
    );
  }
  return allow(plan);
}

/**
 * A snapshot for the UI, so a button can be disabled with an explanation
 * rather than failing when pressed.
 */
export interface OrgLimits {
  plan: BillingPlan;
  mailboxes: { used: number; limit: number; canAdd: boolean };
  members: { used: number; limit: number; canAdd: boolean };
  sharedMailboxes: boolean;
  orgRules: boolean;
  maxFolders: number | null;
  backfillWindowDays: number;
}

export async function limitsForOrg(orgId: string): Promise<OrgLimits> {
  const plan = await planOf(orgId);
  const limits = planFor(plan).limits;
  const db = createAdminSupabase();

  const [{ count: mailboxes }, { count: members }] = await Promise.all([
    db
      .from("mailboxes")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .neq("status", "disconnected"),
    db
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId),
  ]);

  const mailboxCount = mailboxes ?? 0;
  const memberCount = members ?? 0;

  return {
    plan,
    mailboxes: {
      used: mailboxCount,
      limit: limits.mailboxes,
      canAdd: mailboxCount < limits.mailboxes,
    },
    members: {
      used: memberCount,
      limit: limits.teamMembers,
      canAdd: limits.teamMembers > 1 && memberCount < limits.teamMembers,
    },
    sharedMailboxes: limits.sharedMailboxes,
    orgRules: limits.orgRules,
    maxFolders: limits.maxFolders,
    backfillWindowDays: limits.backfillWindowDays,
  };
}
