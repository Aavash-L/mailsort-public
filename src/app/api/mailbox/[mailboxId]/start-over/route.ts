import { NextResponse, type NextRequest } from "next/server";
import { authorizeMailbox, failure } from "@/lib/api";
import { activeJobFor } from "@/lib/sorting/backfill";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import type { Mailbox } from "@/lib/db/types";

/**
 * "Start over."
 *
 * Someone who deletes their folders and wants to begin again had no way to
 * say so: setup runs once, and afterwards the mailbox is stuck with whatever
 * plan it was given, however little of it still exists. Their only option
 * was to disconnect the mailbox and reconnect it, which throws away the
 * decision history and — on Gmail — spends another of the hundred OAuth
 * slots that never come back.
 *
 * This puts the mailbox back into setup instead. Nothing of theirs is
 * touched: no folder is created, renamed or deleted, no mail moves, and the
 * decisions already made stay as history. The scan re-reads the real folder
 * tree, so folders they made or deleted by hand are picked up, and they get
 * to approve a plan again before anything happens.
 *
 * Sorting is paused meanwhile. Filing mail against a plan being rewritten is
 * how mail lands in a folder that is about to disappear.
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

    // Already in setup: there is nothing to start over from.
    if (mailbox.onboarding_state !== "ready") {
      return NextResponse.json(
        { error: "This mailbox is already being set up" },
        { status: 409 },
      );
    }

    /**
     * A catch-up in flight is filing mail against the plan we are about to
     * replace. Cancelling it silently would be worse than refusing: the
     * person would not know their catch-up had stopped.
     */
    const running = await activeJobFor(mailboxId);
    if (running) {
      return NextResponse.json(
        { error: "Wait for the catch-up to finish, or cancel it first" },
        { status: 409 },
      );
    }

    /**
     * The session row is unique per mailbox, so this resets the one that is
     * there rather than making a second. Clearing the plan and the messages
     * matters: a stale plan would be shown as though it were this run's, and
     * the old conversation would be sent to the model as context for a
     * mailbox that has since changed.
     */
    await db
      .from("onboarding_sessions")
      .update({
        status: "scanning",
        plan: null,
        messages: [],
        scan: {},
        scanned_at: null,
        confirmed_at: null,
        error: null,
      })
      .eq("mailbox_id", mailboxId);

    await db
      .from("mailboxes")
      .update({
        onboarding_state: "pending",
        // Nothing is filed while the plan is being rewritten.
        sort_enabled: false,
      })
      .eq("id", mailboxId);

    await recordAudit({
      orgId: mailbox.org_id,
      actorUserId: auth.user.id,
      actorType: "user",
      action: "mailbox.setup_restarted",
      targetType: "mailbox",
      targetId: mailbox.id,
      metadata: { provider: mailbox.provider },
    });

    return NextResponse.json({ next: `/app/onboarding/${mailboxId}` });
  } catch (error) {
    return failure(error, "Could not start over");
  }
}
