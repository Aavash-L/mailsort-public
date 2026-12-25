import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { recordAudit } from "@/lib/audit";
import { sortMessages } from "./sort";
import type { BackfillJob, Mailbox } from "@/lib/db/types";

/**
 * The 14-day catch-up.
 *
 * Newest first, because the mail someone cares about most is the mail that
 * arrived most recently. One page per invocation, with the page cursor
 * persisted, so a timeout or a crash resumes where it stopped rather than
 * starting over — and the progress bar has something honest to report.
 *
 * Anything older than the window is left alone. There is no range picker by
 * design: a product that quietly reorganises three years of archive on first
 * run is not one people trust.
 */

/**
 * Messages per step, bounded by how many network calls the host allows in one
 * request rather than by anything about mail.
 *
 * Each message costs roughly five: metadata, a model call for the ones rules
 * and cache cannot settle, the move itself, the decision row, and the sender
 * cache. Cloudflare allows 50 subrequests per request on the free plan, so a
 * page of 25 died a third of the way through — four messages sorted, counters
 * never written, and the job left sitting at "running" forever.
 *
 * The Workers paid plan allows 10,000, so 60 is comfortable there and roughly
 * eight times faster. BACKFILL_PAGE_SIZE overrides it either way — drop it
 * back to 8 if this ever runs somewhere with the free plan's budget again.
 */
export const BACKFILL_PAGE_SIZE = Number(process.env.BACKFILL_PAGE_SIZE) || 60;

/**
 * The most one catch-up will ever file, newest first.
 *
 * A mailbox with a decade of mail in it should not become a decade of model
 * calls because somebody connected it. The window already bounds this by
 * date; this bounds it by volume as well, for the inbox that receives two
 * thousand messages a fortnight. What is left over is reported rather than
 * silently dropped, and retrying the job cannot walk past the cap because
 * the count lives on the job row, not in memory.
 */
export const BACKFILL_MAX_MESSAGES = Number(process.env.BACKFILL_MAX_MESSAGES) || 2_000;

export interface BackfillStep {
  job: BackfillJob;
  /** Another page remains; the caller should re-enqueue. */
  hasMore: boolean;
  processedThisStep: number;
  /** Set when the run stopped at the volume cap rather than at the end. */
  cappedAt?: number;
  /** Set when the run stopped because the sorting allowance is spent. */
  pausedForQuota?: boolean;
}

export async function loadJob(jobId: string): Promise<BackfillJob | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("backfill_jobs")
    .select("*")
    .eq("id", jobId)
    .maybeSingle<BackfillJob>();
  return data;
}

export async function activeJobFor(mailboxId: string): Promise<BackfillJob | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("backfill_jobs")
    .select("*")
    .eq("mailbox_id", mailboxId)
    .in("status", ["queued", "running", "paused"])
    .limit(1)
    .returns<BackfillJob[]>();
  return data?.[0] ?? null;
}

/**
 * Runs exactly one page. Returning rather than looping is what makes the job
 * interruptible: pause, cancel and a lost worker all become "it simply does
 * not get re-enqueued".
 */
export async function runBackfillStep(params: {
  job: BackfillJob;
  mailbox: Mailbox;
}): Promise<BackfillStep> {
  const db = createAdminSupabase();
  const { job, mailbox } = params;

  const adapter = adapterForMailbox(mailbox);
  const since = new Date(job.window_start);

  if (job.status === "queued") {
    await db
      .from("backfill_jobs")
      .update({ status: "running", started_at: new Date().toISOString() })
      .eq("id", job.id);
  }

  /**
   * Stop at the cap rather than fetching another page. `processed` is on the
   * job row, so an automatic retry resumes against the same number instead
   * of starting a fresh budget.
   */
  const remaining = BACKFILL_MAX_MESSAGES - job.processed;
  if (remaining <= 0) {
    await db
      .from("backfill_jobs")
      .update({ status: "completed", finished_at: new Date().toISOString() })
      .eq("id", job.id);
    return {
      job: { ...job, status: "completed" },
      processedThisStep: 0,
      hasMore: false,
      cappedAt: BACKFILL_MAX_MESSAGES,
    };
  }

  // Gmail returns newest first natively; the Outlook adapter orders by
  // receivedDateTime desc. Either way the user sees recent mail filed first.
  const page = await adapter.listMessages({
    since,
    pageToken: job.page_cursor,
    pageSize: Math.min(BACKFILL_PAGE_SIZE, remaining),
  });

  const messageIds = page.messages.map((m) => m.id).slice(0, remaining);

  const result = messageIds.length
    ? await sortMessages({
        mailbox,
        messageIds,
        batchId: job.id,
        // A re-sort reopens mail an earlier pass left alone, and files the
        // inbox whether or not it has been read. Everything else is shared.
        source: job.mode === "resort" ? "resort" : "backfill",
      })
    : {
        processed: 0, sorted: 0, needsReview: 0,
        skipped: 0, failed: 0, duplicates: 0, held: 0,
      };

  const processedAfter = job.processed + result.processed + result.duplicates + (result.held ?? 0);
  const reachedCap = processedAfter >= BACKFILL_MAX_MESSAGES;
  // The allowance running out pauses the catch-up too: there is no point
  // fetching mail we are not allowed to file.
  const hasMore = page.nextPageToken !== null && !reachedCap && !result.quotaExhausted;

  // The provider's estimate is only meaningful on the first page; after that
  // it drifts. Keep the first non-zero figure so the bar does not jump around.
  const totalEstimated =
    job.total_estimated > 0
      ? job.total_estimated
      : (page.estimatedTotal ?? messageIds.length);

  const { data: updated } = await db
    .from("backfill_jobs")
    .update({
      status: hasMore ? "running" : "completed",
      // Duplicates are messages live sorting already handled; they still count
      // as progress or the bar would stall behind the webhook.
      processed:
        job.processed + result.processed + result.duplicates + (result.held ?? 0),
      sorted: job.sorted + result.sorted,
      needs_review: job.needs_review + result.needsReview,
      // Held mail (unread, with sort-after-read on) is left alone for now and
      // shows up as such; it is filed later, once it has been read.
      skipped: job.skipped + result.skipped + (result.held ?? 0),
      failed: job.failed + result.failed,
      total_estimated: totalEstimated,
      page_cursor: page.nextPageToken,
      finished_at: hasMore ? null : new Date().toISOString(),
    })
    .eq("id", job.id)
    .select("*")
    .single<BackfillJob>();

  if (!hasMore) {
    await db
      .from("mailboxes")
      .update({
        onboarding_state: "ready",
        last_synced_at: new Date().toISOString(),
      })
      .eq("id", mailbox.id);

    await recordAudit({
      orgId: mailbox.org_id,
      actorType: "system",
      action: "backfill.completed",
      targetType: "backfill_job",
      targetId: job.id,
      metadata: {
        mailbox_id: mailbox.id,
        processed: updated?.processed ?? 0,
        sorted: updated?.sorted ?? 0,
        needs_review: updated?.needs_review ?? 0,
      },
    });
  }

  return {
    job: updated ?? job,
    hasMore,
    processedThisStep: result.processed + result.duplicates,
    ...(reachedCap ? { cappedAt: BACKFILL_MAX_MESSAGES } : {}),
    ...(result.quotaExhausted ? { pausedForQuota: true } : {}),
  };
}

export async function setJobStatus(
  jobId: string,
  status: BackfillJob["status"],
  error?: string,
): Promise<void> {
  const db = createAdminSupabase();
  await db
    .from("backfill_jobs")
    .update({
      status,
      error: error ?? null,
      finished_at:
        status === "completed" || status === "failed" || status === "cancelled"
          ? new Date().toISOString()
          : null,
    })
    .eq("id", jobId);
}

export interface BackfillProgress {
  id: string;
  status: BackfillJob["status"];
  windowDays: number;
  processed: number;
  sorted: number;
  needsReview: number;
  skipped: number;
  failed: number;
  totalEstimated: number;
  /** 0-100. Capped, because provider estimates are only ever approximate. */
  percent: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export function toProgress(job: BackfillJob): BackfillProgress {
  const total = Math.max(job.total_estimated, job.processed);
  const percent =
    job.status === "completed"
      ? 100
      : total > 0
        ? Math.min(99, Math.round((job.processed / total) * 100))
        : 0;

  return {
    id: job.id,
    status: job.status,
    windowDays: job.window_days,
    processed: job.processed,
    sorted: job.sorted,
    needsReview: job.needs_review,
    skipped: job.skipped,
    failed: job.failed,
    totalEstimated: total,
    percent,
    startedAt: job.started_at,
    finishedAt: job.finished_at,
    error: job.error,
  };
}
