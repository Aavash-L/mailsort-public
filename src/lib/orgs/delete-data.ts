import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { recordAudit } from "@/lib/audit";
import { disconnectMailbox } from "@/lib/mailboxes/connect";
import type { Mailbox, ProviderSubscription } from "@/lib/db/types";

/**
 * "Disconnect and delete all my data", meant literally.
 *
 * Order matters: tell the provider to stop watching first, then destroy the
 * Vault secrets, then the rows. Doing it the other way round would leave a
 * live subscription pointed at a mailbox we can no longer identify, and a
 * grant nobody can revoke.
 */

export interface DeletionReport {
  mailboxesDisconnected: number;
  subscriptionsStopped: number;
  orgsDeleted: number;
  accountDeleted: boolean;
  warnings: string[];
}

export async function disconnectMailboxCompletely(params: {
  mailboxId: string;
  actorUserId: string;
  request?: Request;
}): Promise<{ warnings: string[] }> {
  const db = createAdminSupabase();
  const warnings: string[] = [];

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", params.mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) return { warnings: ["That mailbox was already gone"] };

  await stopWatching(mailbox, warnings);

  // purge_mailbox_secrets runs inside this, so the Vault entries go before
  // the row that points at them.
  await disconnectMailbox({
    mailboxId: mailbox.id,
    orgId: mailbox.org_id,
    actorUserId: params.actorUserId,
    deleteData: true,
    request: params.request,
  });

  return { warnings };
}

/**
 * Everything: every mailbox, every personal org, and the account itself.
 * Team orgs the user does not solely own are left alone — deleting a shared
 * workspace because one member left would destroy other people's data.
 */
export async function deleteEverything(params: {
  userId: string;
  request?: Request;
}): Promise<DeletionReport> {
  const db = createAdminSupabase();
  const report: DeletionReport = {
    mailboxesDisconnected: 0,
    subscriptionsStopped: 0,
    orgsDeleted: 0,
    accountDeleted: false,
    warnings: [],
  };

  const { data: memberships } = await db
    .from("memberships")
    .select("org_id, role")
    .eq("user_id", params.userId)
    .returns<Array<{ org_id: string; role: string }>>();

  for (const membership of memberships ?? []) {
    const { data: mailboxes } = await db
      .from("mailboxes")
      .select("*")
      .eq("org_id", membership.org_id)
      .returns<Mailbox[]>();

    // Only this user's own mailboxes, plus shared ones if they are the owner.
    const mine = (mailboxes ?? []).filter(
      (mailbox) =>
        mailbox.user_id === params.userId ||
        (mailbox.kind === "shared" && membership.role === "owner"),
    );

    for (const mailbox of mine) {
      const before = report.subscriptionsStopped;
      await stopWatching(mailbox, report.warnings, () => {
        report.subscriptionsStopped++;
      });
      if (report.subscriptionsStopped === before) {
        // No subscription is not a failure; nothing to note.
      }

      await db.rpc("purge_mailbox_secrets", { p_mailbox_id: mailbox.id });
      await db.from("mailboxes").delete().eq("id", mailbox.id);
      report.mailboxesDisconnected++;
    }

    const { data: org } = await db
      .from("orgs")
      .select("id,is_personal")
      .eq("id", membership.org_id)
      .maybeSingle<{ id: string; is_personal: boolean }>();

    const { count: otherMembers } = await db
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("org_id", membership.org_id)
      .neq("user_id", params.userId);

    if (org?.is_personal || (otherMembers ?? 0) === 0) {
      await db.rpc("purge_org", { p_org_id: membership.org_id });
      report.orgsDeleted++;
    } else {
      // A shared workspace outlives any one member.
      await db
        .from("memberships")
        .delete()
        .eq("org_id", membership.org_id)
        .eq("user_id", params.userId);
      report.warnings.push(
        "You were removed from a shared team. Its data belongs to the " +
          "remaining members and was left in place.",
      );
    }
  }

  const { error } = await db.auth.admin.deleteUser(params.userId);
  if (error) {
    report.warnings.push(`Your login could not be removed: ${error.message}`);
  } else {
    report.accountDeleted = true;
  }

  return report;
}

/**
 * Best effort by design: if the provider will not let us cancel a watch, that
 * must not be the reason someone cannot delete their data. Subscriptions
 * expire on their own within days.
 */
async function stopWatching(
  mailbox: Mailbox,
  warnings: string[],
  onStopped?: () => void,
): Promise<void> {
  const db = createAdminSupabase();

  const { data: subscription } = await db
    .from("provider_subscriptions")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .maybeSingle<ProviderSubscription>();

  if (!subscription) return;

  try {
    const adapter = adapterForMailbox(mailbox);
    if (mailbox.provider === "gmail" && "stopSubscription" in adapter) {
      await (adapter as { stopSubscription: () => Promise<void> }).stopSubscription();
    } else if (subscription.subscription_id && "deleteSubscription" in adapter) {
      await (
        adapter as { deleteSubscription: (id: string) => Promise<void> }
      ).deleteSubscription(subscription.subscription_id);
    }
    onStopped?.();
  } catch (error) {
    warnings.push(
      `Could not cancel the push subscription for ${mailbox.email_address}; ` +
        "it will expire on its own within a few days.",
    );
    console.error("[delete] stopWatching", error);
  }

  await db
    .from("provider_subscriptions")
    .delete()
    .eq("mailbox_id", mailbox.id);
}

export async function recordDeletion(params: {
  orgId: string;
  actorUserId: string;
  report: DeletionReport;
  request?: Request;
}): Promise<void> {
  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    action: "account.deleted",
    targetType: "user",
    targetId: params.actorUserId,
    metadata: {
      mailboxes: params.report.mailboxesDisconnected,
      orgs: params.report.orgsDeleted,
    },
    request: params.request,
  });
}
