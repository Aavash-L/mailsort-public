import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { recordAudit } from "@/lib/audit";
import { forgetSender } from "@/lib/classification/sender-cache";
import type { EmailDecision, Folder, Mailbox } from "@/lib/db/types";

/**
 * Undo, at three granularities: one message, one batch, or everything from
 * today. Undo is what makes automatic filing safe to try, so it restores the
 * exact label set the message had and forgets what we learned from the move —
 * repeating a decision the user just rejected is worse than never having made
 * it.
 */

export interface UndoResult {
  undone: number;
  failed: number;
  errors: string[];
}

export async function undoDecision(params: {
  decisionId: string;
  actorUserId: string;
  request?: Request;
}): Promise<UndoResult> {
  const db = createAdminSupabase();
  const { data: decision } = await db
    .from("email_decisions")
    .select("*")
    .eq("id", params.decisionId)
    .maybeSingle<EmailDecision>();

  if (!decision) return { undone: 0, failed: 1, errors: ["No such decision"] };

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", decision.mailbox_id)
    .maybeSingle<Mailbox>();

  if (!mailbox) return { undone: 0, failed: 1, errors: ["Mailbox is gone"] };

  return undoMany({
    mailbox,
    decisions: [decision],
    actorUserId: params.actorUserId,
    request: params.request,
  });
}

export async function undoBatch(params: {
  mailboxId: string;
  batchId: string;
  actorUserId: string;
  request?: Request;
}): Promise<UndoResult> {
  return undoWhere(params, { batchId: params.batchId });
}

/** "Revert everything from today" — the panic button. */
export async function undoSince(params: {
  mailboxId: string;
  since: Date;
  actorUserId: string;
  request?: Request;
}): Promise<UndoResult> {
  return undoWhere(params, { since: params.since });
}

interface UndoScope {
  batchId?: string;
  since?: Date;
}

async function undoWhere(
  params: {
    mailboxId: string;
    actorUserId: string;
    request?: Request;
  },
  scope: UndoScope,
): Promise<UndoResult> {
  const db = createAdminSupabase();

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", params.mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) return { undone: 0, failed: 1, errors: ["Mailbox is gone"] };

  const query = db
    .from("email_decisions")
    .select("*")
    .eq("mailbox_id", params.mailboxId)
    // Only applied moves can be undone; a skip never moved anything and an
    // already-undone decision must not be reversed twice.
    .in("status", ["applied", "review"]);

  if (scope.batchId) query.eq("batch_id", scope.batchId);
  if (scope.since) query.gte("applied_at", scope.since.toISOString());

  const { data: decisions } = await query.returns<EmailDecision[]>();

  return undoMany({
    mailbox,
    decisions: decisions ?? [],
    actorUserId: params.actorUserId,
    request: params.request,
  });
}

async function undoMany(params: {
  mailbox: Mailbox;
  decisions: EmailDecision[];
  actorUserId: string;
  request?: Request;
}): Promise<UndoResult> {
  const { mailbox, decisions } = params;
  const result: UndoResult = { undone: 0, failed: 0, errors: [] };
  if (decisions.length === 0) return result;

  const db = createAdminSupabase();
  const adapter = adapterForMailbox(mailbox);

  const { data: folders } = await db
    .from("folders")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .returns<Folder[]>();
  const providerIdFor = new Map(
    (folders ?? []).map((f) => [f.id, f.provider_folder_id] as const),
  );

  for (const decision of decisions) {
    try {
      const appliedFolderId = decision.to_folder_id
        ? providerIdFor.get(decision.to_folder_id)
        : null;

      await adapter.restoreMessage({
        messageId: decision.provider_message_id,
        addFolderIds: decision.from_provider_ids ?? [],
        removeFolderIds: appliedFolderId ? [appliedFolderId] : [],
      });

      await db
        .from("email_decisions")
        .update({ status: "undone", undone_at: new Date().toISOString() })
        .eq("id", decision.id);

      // The sender cache learned from this move. Undoing it means the lesson
      // was wrong, so drop it rather than repeat the mistake tomorrow.
      if (decision.sender_email) {
        await forgetSender({
          mailboxId: mailbox.id,
          senderEmail: decision.sender_email,
        });
      }

      result.undone++;
    } catch (error) {
      result.failed++;
      const message = error instanceof Error ? error.message : "Unknown error";
      if (result.errors.length < 5) result.errors.push(message);
    }
  }

  await recordAudit({
    orgId: mailbox.org_id,
    actorUserId: params.actorUserId,
    action: "email.undone",
    targetType: "mailbox",
    targetId: mailbox.id,
    metadata: { undone: result.undone, failed: result.failed },
    request: params.request,
  });

  return result;
}

export function startOfToday(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}
