import "server-only";

import { adapterForMailbox } from "@/lib/providers";
import { classifyMessage } from "@/lib/classification/pipeline";
import { classifyWithModel } from "@/lib/classification/classifier";
import {
  countSenderObservations,
  lookupSender,
  recordCacheHit,
} from "@/lib/classification/sender-cache";
import { executeDecision } from "@/lib/classification/execute";
import { subjectFromMetadata } from "@/lib/classification/types";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { quotaForOrg } from "@/lib/billing/stripe";
import { releaseSortingUnit, reserveSortingUnit } from "@/lib/billing/metering";
import { maybeWarnAboutQuota } from "@/lib/billing/quota-notice";
import { SpendCeilingError } from "@/lib/billing/ai-ceiling";
import { backfillWindowDays } from "@/lib/billing/plans";
import { holdReason, type SortMode } from "./eligibility";
import { buildSortingContext } from "./context";
import type { Mailbox, EmailDecision } from "@/lib/db/types";

/**
 * Sort a batch of messages. This is the single path every trigger uses —
 * webhook, delta sweep and backfill alike — so behaviour cannot drift between
 * "live" and "catching up".
 */

export interface SortBatchParams {
  mailbox: Mailbox;
  messageIds: string[];
  batchId?: string | null;
  /** Backfill labels its decisions differently in the activity feed. */
  source?: "live" | "backfill" | "resort";
}

export interface SortBatchResult {
  processed: number;
  sorted: number;
  needsReview: number;
  skipped: number;
  failed: number;
  duplicates: number;
  /**
   * Left alone for now with no decision recorded — unread while the mailbox
   * waits for mail to be read, or outside the catch-up window. Not billed.
   */
  held: number;
  /** Set when the org's monthly allowance ran out partway through. */
  quotaExhausted?: boolean;
  /**
   * Set when our own daily spending ceiling stopped the run. Not the same as
   * a customer's allowance: their mail is untouched and waiting, and it
   * resumes on its own rather than needing an upgrade.
   */
  spendPaused?: boolean;
}

export async function sortMessages(
  params: SortBatchParams,
): Promise<SortBatchResult> {
  const result: SortBatchResult = {
    processed: 0,
    sorted: 0,
    needsReview: 0,
    skipped: 0,
    failed: 0,
    duplicates: 0,
    held: 0,
  };

  if (params.messageIds.length === 0) return result;

  const mode: SortMode = params.source === "resort" ? "resort" : "passive";

  const pending = await withoutAlreadyDecided(
    params.mailbox.id,
    params.messageIds,
    mode,
  );
  result.duplicates = params.messageIds.length - pending.length;
  if (pending.length === 0) return result;

  // Checked before any provider or model call, so an org over its allowance
  // costs nothing rather than being billed for work it cannot use.
  const quota = await quotaForOrg(params.mailbox.org_id);
  if (quota.exhausted) {
    return { ...result, quotaExhausted: true };
  }

  const adapter = adapterForMailbox(params.mailbox);
  const context = await buildSortingContext(params.mailbox);

  // The preview never lands in the database; it exists only in the request to
  // the model. Fetching it here keeps that lifetime as short as possible.
  const metadata = await adapter.getMessageMetadata(pending, {
    includeBodyPreview: true,
  });

  const now = new Date();
  const windowDays = backfillWindowDays(quota.plan);

  for (const message of metadata) {
    // Checked before the model is asked, so a held message costs nothing and
    // leaves no row behind to stop it being sorted later.
    if (holdReason(message, params.mailbox, { now, windowDays, mode })) {
      result.held++;
      continue;
    }

    /**
     * The unit is held before the message is classified or moved. Holding
     * first is what stops two workers spending the last unit on different
     * mail, and stops us moving somebody's email without counting it.
     */
    const admitted = await reserveSortingUnit({ orgId: context.orgId, quota });
    if (!admitted) {
      result.quotaExhausted = true;
      break;
    }

    const subject = {
      ...subjectFromMetadata(message),
      bodyPreview: message.bodyPreview ?? null,
    };

    try {
      const outcome = await classifyMessage(subject, context, {
        lookupSender,
        classify: (input) =>
          classifyWithModel(
            {
              subject: input.subject,
              folderPaths: input.folderPaths,
              approvedRoots: context.approvedRoots,
              folderProfiles: context.folderProfiles,
            },
            { spend: { orgId: context.orgId, mailboxId: params.mailbox.id } },
          ),
        countObservations: countSenderObservations,
      });

      if (outcome.source === "cache") {
        await recordCacheHit({
          mailboxId: context.mailboxId,
          senderEmail: subject.senderEmail,
        });
      }

      const applied = await executeDecision({
        mailbox: params.mailbox,
        adapter,
        subject,
        outcome,
        batchId: params.batchId,
        reconsiderSkipped: mode === "resort",
      });

      /**
       * The decision itself spends the held unit, inside the same
       * transaction that records it. Anything that did not settle the
       * message — a duplicate the filter missed, a provider failure — hands
       * the unit back rather than charging for work not done.
       */
      if (applied.status === "duplicate" || applied.status === "failed") {
        await releaseSortingUnit(context.orgId);
      }

      result.processed++;
      if (applied.status === "applied") result.sorted++;
      else if (applied.status === "review") result.needsReview++;
      else if (applied.status === "skipped") result.skipped++;
      else if (applied.status === "duplicate") result.duplicates++;
      else if (applied.status === "failed") result.failed++;
    } catch (error) {
      /**
       * Our own ceiling, not their allowance. Nothing is recorded against the
       * message: it stays in the inbox, undecided, and the next run picks it
       * up. Marking it failed would make our cost control look like their
       * mail breaking.
       */
      if (error instanceof SpendCeilingError) {
        await releaseSortingUnit(context.orgId);
        result.spendPaused = true;
        break;
      }

      // One bad message must not sink the batch. The decision row records the
      // failure so it can be retried or inspected later.
      await releaseSortingUnit(context.orgId);
      result.processed++;
      result.failed++;
      console.error(
        "[sort] message failed",
        params.mailbox.id,
        message.id,
        error instanceof Error ? error.message : error,
      );
    }
  }

  /**
   * Said once per period, after the work rather than before it: the warning
   * should reflect what has actually been sorted, and it must never be the
   * reason a batch of mail failed.
   */
  if (result.processed > 0) {
    await maybeWarnAboutQuota({
      orgId: context.orgId,
      quota: await quotaForOrg(params.mailbox.org_id),
      periodStart: context.usagePeriodStart,
    }).catch((error) => console.error("[quota warning]", error));
  }

  return result;
}

/**
 * Idempotency, checked in bulk before any provider work. The unique index is
 * the real guarantee; this just avoids paying for metadata and a model call
 * on messages already decided.
 */
async function withoutAlreadyDecided(
  mailboxId: string,
  messageIds: string[],
  mode: SortMode = "passive",
): Promise<string[]> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("email_decisions")
    .select("provider_message_id,status")
    .eq("mailbox_id", mailboxId)
    .in("provider_message_id", messageIds)
    .returns<Pick<EmailDecision, "provider_message_id" | "status">[]>();

  /**
   * A previous failure is worth another attempt; anything else is settled.
   *
   * A re-sort also reopens `skipped`. "Nothing here fits" was a judgement
   * about the folders that existed at the time, and the reason somebody
   * presses the button is usually that they have just made new ones. Mail
   * already filed or sent to review stays settled either way: re-filing it
   * would fight a decision the person has seen.
   */
  const reopenable = new Set<string>(
    mode === "resort" ? ["failed", "skipped"] : ["failed"],
  );
  const settled = new Set(
    (data ?? [])
      .filter((row) => !reopenable.has(row.status))
      .map((row) => row.provider_message_id),
  );
  return messageIds.filter((id) => !settled.has(id));
}

