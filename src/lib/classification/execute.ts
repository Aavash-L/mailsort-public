import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { commitDecision } from "@/lib/billing/metering";
import { recordAudit } from "@/lib/audit";
import { comparablePath } from "@/lib/providers/path";
import { ProviderError } from "@/lib/providers/errors";
import { rememberSender } from "./sender-cache";
import type { MailAdapter, ProviderFolder } from "@/lib/providers/types";
import type {
  ClassificationOutcome,
  ClassificationSubject,
} from "./types";
import type { EmailDecision, Folder, Mailbox } from "@/lib/db/types";

/**
 * Turns a decision into an actual move, exactly once.
 *
 * Idempotency is enforced by the unique index on
 * (mailbox_id, provider_message_id): if a webhook and the backfill race for
 * the same message, the second one finds the existing row and stops.
 */

export interface ExecuteParams {
  mailbox: Mailbox;
  adapter: MailAdapter;
  subject: ClassificationSubject;
  outcome: ClassificationOutcome;
  /** Groups a backfill batch so it can be undone in one go. */
  batchId?: string | null;
  actorUserId?: string | null;
  /**
   * A re-sort reopens a message we previously left alone. Filing and review
   * still stand — only "nothing fitted" is reconsidered.
   */
  reconsiderSkipped?: boolean;
}

export interface ExecuteResult {
  status: "applied" | "review" | "skipped" | "duplicate" | "failed";
  decisionId: string | null;
  toFolderPath: string | null;
  error?: string;
}

export async function executeDecision(
  params: ExecuteParams,
): Promise<ExecuteResult> {
  const { mailbox, adapter, subject, outcome } = params;
  const db = createAdminSupabase();

  // --- idempotency ----------------------------------------------------------
  const { data: existing } = await db
    .from("email_decisions")
    .select("id,status,to_folder_path")
    .eq("mailbox_id", mailbox.id)
    .eq("provider_message_id", subject.messageId)
    .maybeSingle<Pick<EmailDecision, "id" | "status" | "to_folder_path">>();

  const reopenable =
    existing?.status === "failed" ||
    (params.reconsiderSkipped && existing?.status === "skipped");

  if (existing && !reopenable) {
    return {
      status: "duplicate",
      decisionId: existing.id,
      toFolderPath: existing.to_folder_path,
    };
  }

  // Nothing to do, but still record it so the message is not reconsidered
  // on every sync.
  if (!outcome.folderPath) {
    const id = await upsertDecision(params, {
      status: "skipped",
      toFolderId: null,
      appliedAt: null,
    });
    return { status: "skipped", decisionId: id, toFolderPath: null };
  }

  try {
    let folder = await ensureFolder({
      mailbox,
      adapter,
      path: outcome.folderPath,
      createdByAi: outcome.createNewFolder,
    });

    const moveInto = async (destination: Folder) =>
      adapter.moveOrLabel({
        messageId: subject.messageId,
        destinationFolderId: destination.provider_folder_id!,
        // Filing mail and emptying the inbox are two different wishes. Someone
        // who wants the label but not the archive keeps the message in view.
        removeFromInbox: !mailbox.keep_in_inbox,
        removeFolderIds: gmailLabelsToStrip(
          mailbox,
          subject,
          destination,
          await managedFolderIdsFor(mailbox),
        ),
      });

    let move;
    try {
      move = await moveInto(folder);
    } catch (error) {
      /**
       * The folder went away between our last reconciliation and now — the
       * usual cause is somebody deleting the label in their mail client
       * minutes ago. Forget the dead id and resolve the path again, which
       * adopts the folder if it is back and recreates it if it is not.
       * Once only: a second failure is a real one.
       */
      if (!isMissingFolder(error)) throw error;
      folder = await ensureFolder({
        mailbox,
        adapter,
        path: outcome.folderPath,
        createdByAi: outcome.createNewFolder,
        forgetProviderId: true,
      });
      move = await moveInto(folder);
    }

    const decisionId = await upsertDecision(params, {
      status: outcome.needsReview ? "review" : "applied",
      toFolderId: folder.id,
      appliedAt: new Date(),
      // Outlook hands back a new id on move; keep it or the next delta pass
      // treats this as an unseen message.
      providerMessageId: move.newMessageId,
      fromProviderIds: move.removedFolderIds,
    });

    // Only teach the cache from confident, automatic decisions. A review is
    // by definition not something to repeat.
    if (!outcome.needsReview && outcome.source !== "rule") {
      await rememberSender({
        orgId: mailbox.org_id,
        mailboxId: mailbox.id,
        senderEmail: subject.senderEmail,
        senderDomain: subject.senderDomain,
        folderPath: folder.path,
        folderId: folder.id,
        confidence: outcome.confidence,
        decidedBy: outcome.source,
      });
    }

    await recordAudit({
      orgId: mailbox.org_id,
      actorUserId: params.actorUserId ?? null,
      actorType: outcome.source === "ai" ? "ai" : "system",
      action: outcome.needsReview ? "email.routed_to_review" : "email.sorted",
      targetType: "email_decision",
      targetId: decisionId,
      metadata: {
        mailbox_id: mailbox.id,
        to_folder: folder.path,
        source: outcome.source,
        confidence: outcome.confidence,
      },
    });

    return {
      status: outcome.needsReview ? "review" : "applied",
      decisionId,
      toFolderPath: folder.path,
    };
  } catch (error) {
    const message =
      error instanceof ProviderError || error instanceof Error
        ? error.message
        : "Unknown error";

    const decisionId = await upsertDecision(params, {
      status: "failed",
      toFolderId: null,
      appliedAt: null,
      error: message,
    });

    return {
      status: "failed",
      decisionId,
      toFolderPath: null,
      error: message,
    };
  }
}

/**
 * Finds the folder in our mirror, or creates it in the mailbox and records it.
 * Safe to call concurrently: the adapter adopts an existing folder on a 409
 * and the upsert is keyed on (mailbox_id, path).
 */
export async function ensureFolder(params: {
  mailbox: Mailbox;
  adapter: MailAdapter;
  path: string;
  createdByAi: boolean;
  /** Ignore the id we have recorded and ask the mailbox again. */
  forgetProviderId?: boolean;
}): Promise<Folder> {
  const db = createAdminSupabase();
  const target = comparablePath(params.path);

  const { data: mirrored } = await db
    .from("folders")
    .select("*")
    .eq("mailbox_id", params.mailbox.id)
    .returns<Folder[]>();

  /**
   * `is_active` is false when reconciliation last looked and the folder was
   * no longer in the mailbox — somebody deleted it in Gmail or Outlook. Its
   * recorded provider id is therefore known to be dead, and filing into it
   * fails with "labelId not found". Re-resolve instead of trusting it.
   */
  const known = params.forgetProviderId
    ? undefined
    : (mirrored ?? []).find(
        (f) => comparablePath(f.path) === target && f.provider_folder_id && f.is_active,
      );
  if (known) return known;

  // Not in the mirror; it may still exist in the mailbox.
  const remote = await findOrCreateRemote(params);

  const { data: saved, error } = await db
    .from("folders")
    .upsert(
      {
        org_id: params.mailbox.org_id,
        mailbox_id: params.mailbox.id,
        provider_folder_id: remote.id,
        name: remote.name,
        path: remote.path,
        kind: remote.kind === "system" ? "system" : "managed",
        origin: params.createdByAi ? "ai" : "user",
        // It exists in the mailbox again, whether adopted or just recreated.
        // Without this the row stays inactive and every message re-resolves.
        is_active: true,
      },
      { onConflict: "mailbox_id,path" },
    )
    .select("*")
    .single<Folder>();

  if (error || !saved) {
    throw new Error(`Could not record folder ${params.path}: ${error?.message}`);
  }
  return saved;
}

async function findOrCreateRemote(params: {
  adapter: MailAdapter;
  path: string;
}): Promise<ProviderFolder> {
  const target = comparablePath(params.path);
  const folders = await params.adapter.listFolders();
  const existing = folders.find((f) => comparablePath(f.path) === target);
  if (existing) return existing;
  return params.adapter.createFolder(params.path);
}

/**
 * Did the provider refuse because the destination folder is not there?
 *
 * Gmail answers a deleted label with 400 "labelId not found" rather than a
 * 404, so the shared mapping turns that into `not_found` and this reads the
 * code rather than matching prose twice.
 */
function isMissingFolder(error: unknown): boolean {
  return error instanceof ProviderError && error.code === "not_found";
}

/**
 * Gmail files by labelling, so a message can carry the labels of a previous
 * decision. Strip our own managed labels on the way, and leave the user's
 * own labels and every system label alone.
 */
function gmailLabelsToStrip(
  mailbox: Mailbox,
  subject: ClassificationSubject,
  destination: Folder,
  managedFolderIds: string[],
): string[] {
  if (mailbox.provider !== "gmail") return [];

  // Only labels Mailsort put there. Every user-created Gmail label also has an
  // id beginning "Label_", so matching on the prefix stripped the user's own
  // organisation off their mail — a label they made by hand, silently removed
  // because we happened to file the message somewhere else. Nothing we did not
  // create is ours to take off.
  const ours = new Set(managedFolderIds);
  return subject.currentFolderIds.filter(
    (id) => ours.has(id) && id !== destination.provider_folder_id,
  );
}

/**
 * The provider ids of every folder this mailbox has on record.
 *
 * Read per decision rather than cached: a folder created earlier in the same
 * pass must count, or its label is the one left behind.
 */
async function managedFolderIdsFor(mailbox: Mailbox): Promise<string[]> {
  if (mailbox.provider !== "gmail") return [];

  const { data } = await createAdminSupabase()
    .from("folders")
    .select("provider_folder_id")
    .eq("mailbox_id", mailbox.id)
    .returns<Array<{ provider_folder_id: string | null }>>();

  return (data ?? [])
    .map((row) => row.provider_folder_id)
    .filter((id): id is string => Boolean(id));
}

/**
 * The decision and the customer's usage, written together.
 *
 * One database function does both: without that, a crash between filing the
 * mail and counting it loses the count, and two batches counting at once lose
 * each other's increments. The unique index on (mailbox_id,
 * provider_message_id) is what makes a retry free rather than a double charge.
 */
async function upsertDecision(
  params: ExecuteParams,
  outcome: {
    status: EmailDecision["status"];
    toFolderId: string | null;
    appliedAt: Date | null;
    error?: string;
    providerMessageId?: string;
    fromProviderIds?: string[];
  },
): Promise<string> {
  const { decisionId } = await commitDecision({
    org_id: params.mailbox.org_id,
    mailbox_id: params.mailbox.id,
    provider_message_id: outcome.providerMessageId ?? params.subject.messageId,
    provider_thread_id: params.subject.threadId,
    sender_email: params.subject.senderEmail,
    sender_domain: params.subject.senderDomain,
    // Metadata only. The body preview the model saw is not stored.
    subject: params.subject.subject,
    received_at: params.subject.receivedAt.toISOString(),
    from_folder_path: params.subject.currentFolderPaths[0] ?? null,
    from_provider_ids: outcome.fromProviderIds ?? params.subject.currentFolderIds,
    to_folder_path: params.outcome.folderPath,
    to_folder_id: outcome.toFolderId,
    suggested_path: params.outcome.suggestedPath,
    source: params.outcome.source,
    rule_id: params.outcome.ruleId,
    confidence: params.outcome.confidence,
    reason: params.outcome.reason,
    status: outcome.status,
    batch_id: params.batchId ?? null,
    applied_at: outcome.appliedAt?.toISOString() ?? null,
    error: outcome.error ?? null,
  });
  return decisionId;
}
