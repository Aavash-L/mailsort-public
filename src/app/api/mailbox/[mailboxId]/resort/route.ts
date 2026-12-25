import { NextResponse, type NextRequest } from "next/server";
import { authorizeMailbox, failure } from "@/lib/api";
import { activeJobFor, toProgress } from "@/lib/sorting/backfill";
import { reconcileFolders } from "@/lib/folders/reconcile";
import { backfillRun, inngest } from "@/inngest/client";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { billingFor, quotaForOrg } from "@/lib/billing/stripe";
import { backfillWindowDays } from "@/lib/billing/plans";
import { recordAudit } from "@/lib/audit";
import { adapterForMailbox } from "@/lib/providers";
import type { BackfillJob, Mailbox } from "@/lib/db/types";

/**
 * "Sort my inbox now."
 *
 * The catch-up that runs at setup sees a mailbox once. Somebody who makes a
 * folder a week later has no way to say "and now do the mail I already
 * have" — their inbox keeps the messages an earlier pass decided nothing
 * fitted, and nothing ever reconsiders them. This is that button.
 *
 * It reuses the backfill job wholesale: same window, same paging, same
 * volume cap, same pause when the allowance runs out. Only two things
 * differ, both in `mode: "resort"` — messages previously recorded as
 * skipped are reopened, and unread mail is filed rather than held, because
 * asking for the inbox to be sorted is not the same as waiting to read it.
 *
 * Folders are reconciled first. The usual reason for pressing this is that
 * the folders just changed, and filing into a stale picture of the mailbox
 * is how mail ends up in the wrong place.
 */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  try {
    const db = createAdminSupabase();
    const { data: mailbox } = await db
      .from("mailboxes")
      .select("*")
      .eq("id", mailboxId)
      .maybeSingle<Mailbox>();

    if (!mailbox) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }

    if (mailbox.status === "needs_reauth") {
      return NextResponse.json(
        { error: "Reconnect this mailbox first" },
        { status: 400 },
      );
    }

    if (mailbox.onboarding_state !== "ready") {
      return NextResponse.json(
        { error: "Finish setting this mailbox up first" },
        { status: 409 },
      );
    }

    // One catch-up at a time, enforced by the unique index as well. Two
    // passes over one mailbox fight each other, and on Outlook a move mints
    // a new id, so the loser fails with "object not found in the store".
    const running = await activeJobFor(mailboxId);
    if (running) {
      return NextResponse.json(
        {
          error: "A catch-up is already running on this mailbox",
          backfill: toProgress(running),
        },
        { status: 409 },
      );
    }

    // Nothing to spend, nothing to do — and saying so is better than starting
    // a job that pauses on its first page.
    const quota = await quotaForOrg(mailbox.org_id);
    if (quota.exhausted) {
      return NextResponse.json(
        { error: "This workspace has used its sorting allowance" },
        { status: 402 },
      );
    }

    // Read the real folder tree before filing anything into it.
    await reconcileFolders(mailbox, adapterForMailbox(mailbox));

    const billing = await billingFor(mailbox.org_id);
    const windowDays = backfillWindowDays(billing?.plan);
    const windowStart = new Date();
    windowStart.setDate(windowStart.getDate() - windowDays);

    const { data: job, error } = await db
      .from("backfill_jobs")
      .insert({
        org_id: mailbox.org_id,
        mailbox_id: mailbox.id,
        status: "queued",
        mode: "resort",
        window_days: windowDays,
        window_start: windowStart.toISOString(),
      })
      .select("*")
      .single<BackfillJob>();

    if (error || !job) {
      return NextResponse.json(
        { error: "Could not start the sort" },
        { status: 500 },
      );
    }

    await recordAudit({
      orgId: mailbox.org_id,
      actorUserId: auth.user.id,
      actorType: "user",
      action: "backfill.resort_started",
      targetType: "backfill_job",
      targetId: job.id,
      metadata: { mailbox_id: mailbox.id, window_days: windowDays },
    });

    /**
     * As in setup: the row is the record, the event is only a nudge. If the
     * queue is unreachable the resume-backfills cron picks the job up, so a
     * failure here is not worth failing the request over.
     */
    let queued = true;
    try {
      await inngest.send(
        backfillRun.create({ jobId: job.id, mailboxId: mailbox.id }),
      );
    } catch (sendError) {
      queued = false;
      console.error(
        "[resort] could not reach the queue; the cron will pick this up",
        sendError instanceof Error ? sendError.message : sendError,
      );
    }

    return NextResponse.json({ backfill: toProgress(job), queued });
  } catch (error) {
    return failure(error, "Could not start the sort");
  }
}
