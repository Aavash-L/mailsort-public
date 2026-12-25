import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { inngest, backfillRun } from "@/inngest/client";
import { backfillWindowDays } from "./plans";
import type { BillingPlan, Mailbox } from "@/lib/db/types";

/**
 * Picking up again after an allowance renews.
 *
 * Sorting that paused at the limit left mail sitting in the inbox, untouched
 * and undecided. When the period rolls over we catch up on it — but only what
 * is still worth filing: the plan's 14-day window, newest first, and no more
 * than one backfill's worth. Older mail is deliberately left alone, because
 * the promise has always been that nothing older than the catch-up window is
 * ever touched, and being paused does not change that.
 *
 * Nothing here marks unprocessed mail as done. A message outside the window
 * simply keeps no decision row, which is what "we left it alone" looks like
 * everywhere else in the system.
 */

/** One catch-up run, so a long pause cannot become an unbounded burst. */
export const CATCH_UP_CAP = 2_000;

export interface CatchUpResult {
  mailboxes: number;
  /** Days of mail the window covers; anything older is not fetched. */
  windowDays: number;
  /** True when the pause was longer than the window, so some mail is skipped. */
  olderMailSkipped: boolean;
}

export async function startRenewalCatchUp(params: {
  orgId: string;
  plan: BillingPlan;
  /** When sorting paused, if known: what is older than this was never held up. */
  pausedSince?: Date | null;
}): Promise<CatchUpResult> {
  const db = createAdminSupabase();
  const windowDays = backfillWindowDays(params.plan);
  const windowStart = new Date(Date.now() - windowDays * 86_400_000);

  const { data: mailboxes } = await db
    .from("mailboxes")
    .select("*")
    .eq("org_id", params.orgId)
    .eq("status", "active")
    .eq("sort_enabled", true)
    .returns<Mailbox[]>();

  const active = mailboxes ?? [];
  const started: string[] = [];

  for (const mailbox of active) {
    // One catch-up at a time per mailbox: the backfill table already enforces
    // this with a unique index, and racing it would only produce an error.
    const { data: running } = await db
      .from("backfill_jobs")
      .select("id")
      .eq("mailbox_id", mailbox.id)
      .in("status", ["queued", "running", "paused"])
      .limit(1)
      .returns<Array<{ id: string }>>();
    if (running?.length) continue;

    const { data: job } = await db
      .from("backfill_jobs")
      .insert({
        org_id: mailbox.org_id,
        mailbox_id: mailbox.id,
        status: "queued",
        window_days: windowDays,
        window_start: windowStart.toISOString(),
      })
      .select("id")
      .single<{ id: string }>();

    if (job) started.push(job.id);
    if (job) {
      await inngest.send(backfillRun.create({ jobId: job.id, mailboxId: mailbox.id }));
    }
  }

  return {
    mailboxes: started.length,
    windowDays,
    olderMailSkipped: params.pausedSince
      ? params.pausedSince.getTime() < windowStart.getTime()
      : false,
  };
}
