import { NextResponse, type NextRequest } from "next/server";
import { authorizeMailbox, failure } from "@/lib/api";
import { adapterForMailboxId } from "@/lib/providers";
import { loadSession } from "@/lib/onboarding/session";
import { applyPlan } from "@/lib/onboarding/apply";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { backfillWindowDays } from "@/lib/billing/plans";
import { billingFor } from "@/lib/billing/stripe";
import {
  backfillRun,
  inngest,
  mailboxChanged,
  mailboxSubscribe,
} from "@/inngest/client";

/**
 * The moment the user says yes: create the folders, save the rules, turn
 * sorting on. The backfill is queued separately in the next phase; this route
 * records that it is wanted so nothing is lost in between.
 */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  try {
    const session = await loadSession(mailboxId);
    if (!session?.plan) {
      return NextResponse.json(
        { error: "There is no plan to confirm yet" },
        { status: 400 },
      );
    }

    const db = createAdminSupabase();
    const { adapter, mailbox } = await adapterForMailboxId(mailboxId);

    await db
      .from("onboarding_sessions")
      .update({ status: "applying" })
      .eq("mailbox_id", mailboxId);

    const result = await applyPlan({
      mailbox,
      adapter,
      plan: session.plan,
      actorUserId: auth.user.id,
      request,
    });

    // Queue the 14-day backfill. The backfill worker lands in the next phase;
    // recording the row now means a confirmed mailbox never silently skips it.
    const billing = await billingFor(mailbox.org_id);
    const windowDays = backfillWindowDays(billing?.plan);
    const windowStart = new Date();
    windowStart.setDate(windowStart.getDate() - windowDays);

    /**
     * A mailbox that has caught up before is being set up again — somebody
     * pressed "Start over". Its mail already carries decisions from the old
     * plan, and an ordinary catch-up treats those as settled, so approving a
     * brand new folder structure would file nothing into it. Reopening what
     * was skipped is the whole point of setting up again.
     */
    const { count: previousRuns } = await db
      .from("backfill_jobs")
      .select("id", { count: "exact", head: true })
      .eq("mailbox_id", mailbox.id);

    const { data: job } = await db
      .from("backfill_jobs")
      .insert({
        org_id: mailbox.org_id,
        mailbox_id: mailbox.id,
        status: "queued",
        mode: (previousRuns ?? 0) > 0 ? "resort" : "initial",
        window_days: windowDays,
        window_start: windowStart.toISOString(),
      })
      .select("id")
      .single<{ id: string }>();

    /**
     * Start watching for new mail, sweep once so anything that arrived during
     * onboarding is not left behind, and begin the catch-up.
     *
     * Deliberately not fatal. By this point the folders exist, the rules are
     * saved and sorting is on — the setup succeeded. If the queue is
     * unreachable, the work is already recorded: the backfill row is queued
     * and resume-backfills picks it up, renew-subscriptions creates the
     * subscription, and the sweep catches any mail in between. Failing the
     * whole request here would tell the user their setup broke when it did
     * not, and leave them with no way to move forward.
     */
    let queued = true;
    try {
      await inngest.send([
        mailboxSubscribe.create({ mailboxId: mailbox.id }),
        mailboxChanged.create({ mailboxId: mailbox.id, reason: "confirm" }),
        ...(job
          ? [backfillRun.create({ jobId: job.id, mailboxId: mailbox.id })]
          : []),
      ]);
    } catch (error) {
      queued = false;
      console.error(
        "[confirm] could not reach the queue; crons will pick this up",
        error instanceof Error ? error.message : error,
      );
    }

    return NextResponse.json({ ok: true, queued, ...result });
  } catch (error) {
    const db = createAdminSupabase();
    await db
      .from("onboarding_sessions")
      .update({
        status: "failed",
        error: error instanceof Error ? error.message : "Could not apply plan",
      })
      .eq("mailbox_id", mailboxId);
    return failure(error, "Could not set up your folders");
  }
}

export const maxDuration = 300;
