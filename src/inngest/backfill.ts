import { NonRetriableError } from "inngest";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { ProviderError } from "@/lib/providers/errors";
import {
  loadJob,
  runBackfillStep,
  setJobStatus,
} from "@/lib/sorting/backfill";
import { backfillRun, cron, inngest, PER_MAILBOX } from "./client";
import type { BackfillJob, Mailbox } from "@/lib/db/types";

/**
 * One page per invocation, re-enqueuing itself until the window is exhausted.
 *
 * A single long-running function would lose all its progress to one timeout
 * and could not be paused. This shape makes pause, cancel and a lost worker
 * all the same thing: the job simply does not get re-enqueued.
 */
export const runBackfill = inngest.createFunction(
  {
    id: "run-backfill",
    name: "Sort the last 14 days, one page at a time",
    triggers: [backfillRun],
    // Serialised per mailbox: two pages at once would both advance the cursor.
    concurrency: PER_MAILBOX,
    retries: 3,
  },
  async ({ event, step }) => {
    const loaded = await step.run("load-job", async () => {
      const job = await loadJob(event.data.jobId);
      if (!job) throw new NonRetriableError("That backfill no longer exists");

      const db = createAdminSupabase();
      const { data: mailbox } = await db
        .from("mailboxes")
        .select("*")
        .eq("id", job.mailbox_id)
        .maybeSingle<Mailbox>();
      if (!mailbox) throw new NonRetriableError("That mailbox no longer exists");

      return { job, mailbox };
    });

    const { job, mailbox } = loaded as { job: BackfillJob; mailbox: Mailbox };

    // Re-read rather than trust the event: pause and cancel happen between
    // pages, and this is where they take effect.
    if (job.status === "paused") return { paused: true };
    if (job.status === "cancelled" || job.status === "completed") {
      return { finished: job.status };
    }
    if (!mailbox.sort_enabled || mailbox.status !== "active") {
      await step.run("pause-inactive", () =>
        setJobStatus(job.id, "paused", "Sorting is off for this mailbox"),
      );
      return { paused: true };
    }

    const outcome = await step.run("sort-one-page", async () => {
      try {
        return await runBackfillStep({ job, mailbox });
      } catch (error) {
        if (error instanceof ProviderError && error.needsReauth) {
          await setJobStatus(
            job.id,
            "paused",
            "Reconnect this mailbox to finish catching up",
          );
          throw new NonRetriableError(error.message);
        }
        throw error;
      }
    });

    if (outcome.hasMore) {
      await step.sendEvent(
        "next-page",
        backfillRun.create({ jobId: job.id, mailboxId: mailbox.id }),
      );
    }

    return {
      processed: outcome.job.processed,
      sorted: outcome.job.sorted,
      needsReview: outcome.job.needs_review,
      hasMore: outcome.hasMore,
    };
  },
);

/**
 * Picks up jobs that never started, or stalled partway. Confirm sends the
 * first event directly; this exists so a lost event or a worker that died
 * mid-page does not leave a mailbox permanently half-sorted.
 */
export const resumeBackfills = inngest.createFunction(
  {
    id: "resume-backfills",
    name: "Restart stalled backfills",
    triggers: [cron("*/10 * * * *")],
  },
  async ({ step }) => {
    const stalled = await step.run("find-stalled", async () => {
      const db = createAdminSupabase();
      const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();

      const { data } = await db
        .from("backfill_jobs")
        .select("*")
        .in("status", ["queued", "running"])
        .lt("updated_at", staleBefore)
        .returns<BackfillJob[]>();

      return data ?? [];
    });

    if (stalled.length === 0) return { resumed: 0 };

    await step.sendEvent(
      "resume",
      stalled.map((job) =>
        backfillRun.create({ jobId: job.id, mailboxId: job.mailbox_id }),
      ),
    );

    return { resumed: stalled.length };
  },
);

export const backfillFunctions = [runBackfill, resumeBackfills];
