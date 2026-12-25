import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure } from "@/lib/api";
import { activeJobFor, loadJob, setJobStatus, toProgress } from "@/lib/sorting/backfill";
import { backfillRun, inngest } from "@/inngest/client";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { BackfillJob } from "@/lib/db/types";

/** Progress for the bar. Polled while a backfill is running. */
export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const db = createAdminSupabase();
  const { data } = await db
    .from("backfill_jobs")
    .select("*")
    .eq("mailbox_id", mailboxId)
    .order("created_at", { ascending: false })
    .limit(1)
    .returns<BackfillJob[]>();

  const job = data?.[0];
  return NextResponse.json({ backfill: job ? toProgress(job) : null });
}

const actionSchema = z.object({
  action: z.enum(["pause", "resume", "cancel"]),
});

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }

  try {
    const job = await activeJobFor(mailboxId);
    if (!job) {
      return NextResponse.json(
        { error: "There is no catch-up running" },
        { status: 404 },
      );
    }

    if (parsed.data.action === "pause") {
      await setJobStatus(job.id, "paused");
    } else if (parsed.data.action === "cancel") {
      await setJobStatus(job.id, "cancelled");
    } else {
      await setJobStatus(job.id, "queued");
      // Resuming picks up from the stored page cursor, not from the start.
      await inngest.send(
        backfillRun.create({ jobId: job.id, mailboxId }),
      );
    }

    const updated = await loadJob(job.id);
    return NextResponse.json({
      backfill: updated ? toProgress(updated) : null,
    });
  } catch (error) {
    return failure(error, "Could not change the catch-up");
  }
}
