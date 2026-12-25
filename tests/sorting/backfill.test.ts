import { describe, expect, it, vi, beforeEach } from "vitest";
import type { BackfillJob, Mailbox } from "@/lib/db/types";

/**
 * The catch-up runs one page per invocation and persists its cursor, so the
 * behaviour that matters is: does it resume where it stopped, does it stay
 * inside the 14-day window, and does the bar tell the truth.
 */

let listed: Array<{ ids: string[]; next: string | null; estimate: number | null }> = [];
let listCall = 0;
const listArgs: Array<Record<string, unknown>> = [];
let sortResult = {
  processed: 0, sorted: 0, needsReview: 0, skipped: 0, failed: 0, duplicates: 0,
};
let updates: Record<string, unknown> = {};
let mailboxUpdates: Record<string, unknown> = {};

vi.mock("@/lib/providers", () => ({
  adapterForMailbox: () => ({
    listMessages: vi.fn(async (options: Record<string, unknown>) => {
      listArgs.push(options);
      const page = listed[listCall++] ?? { ids: [], next: null, estimate: 0 };
      return {
        messages: page.ids.map((id) => ({ id, threadId: null })),
        nextPageToken: page.next,
        estimatedTotal: page.estimate,
      };
    }),
  }),
}));

vi.mock("@/lib/sorting/sort", () => ({
  sortMessages: vi.fn(async () => sortResult),
}));

vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const builder = {
        update: (patch: Record<string, unknown>) => {
          if (table === "backfill_jobs") updates = { ...updates, ...patch };
          if (table === "mailboxes") mailboxUpdates = { ...mailboxUpdates, ...patch };
          return builder;
        },
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        lt: () => builder,
        limit: () => builder,
        order: () => builder,
        single: async () => ({ data: { ...job(), ...updates } }),
        maybeSingle: async () => ({ data: { ...job(), ...updates } }),
        returns: async () => ({ data: [] }),
      };
      return builder;
    },
  }),
}));

const { runBackfillStep, toProgress, BACKFILL_PAGE_SIZE } = await import(
  "@/lib/sorting/backfill"
);

function job(overrides: Partial<BackfillJob> = {}): BackfillJob {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    org_id: "org-1",
    mailbox_id: "mb-1",
    status: "queued",
    mode: "initial",
    window_days: 14,
    window_start: new Date("2026-08-28T00:00:00Z").toISOString(),
    total_estimated: 0,
    processed: 0, sorted: 0, needs_review: 0, skipped: 0, failed: 0,
    page_cursor: null,
    inngest_run_id: null,
    error: null,
    started_at: null,
    finished_at: null,
    created_at: "2026-09-11T00:00:00Z",
    updated_at: "2026-09-11T00:00:00Z",
    ...overrides,
  };
}

function mailbox(): Mailbox {
  return {
    id: "mb-1", org_id: "org-1", user_id: "u1", provider: "gmail",
    kind: "personal", email_address: "sam@example.com", display_name: null,
    provider_account_id: "s", provider_tenant_id: null, scopes: [],
    status: "active", onboarding_state: "confirmed", sort_enabled: true,
    auto_create_folders: true, keep_in_inbox: false, sort_after_read: false,
    min_emails_for_folder: 2,
    confidence_threshold: 0.85, review_folder_id: null, last_synced_at: null,
    last_error: null, connected_at: null,
    created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z",
  };
}

beforeEach(() => {
  listCall = 0;
  listArgs.length = 0;
  updates = {};
  mailboxUpdates = {};
  listed = [{ ids: ["m1", "m2"], next: "page-2", estimate: 120 }];
  sortResult = {
    processed: 2, sorted: 2, needsReview: 0, skipped: 0, failed: 0, duplicates: 0,
  };
});

describe("runBackfillStep", () => {
  /** The whole point of the window: older mail is never touched. */
  it("asks only for mail inside the window", async () => {
    await runBackfillStep({ job: job(), mailbox: mailbox() });
    expect(listArgs[0]!.since).toEqual(new Date("2026-08-28T00:00:00Z"));
  });

  it("works a page at a time rather than pulling everything at once", async () => {
    await runBackfillStep({ job: job(), mailbox: mailbox() });
    expect(listArgs[0]!.pageSize).toBe(BACKFILL_PAGE_SIZE);
  });

  it("resumes from the stored cursor instead of starting over", async () => {
    await runBackfillStep({
      job: job({ page_cursor: "page-7", status: "running" }),
      mailbox: mailbox(),
    });
    expect(listArgs[0]!.pageToken).toBe("page-7");
  });

  it("reports more work when the provider has another page", async () => {
    const result = await runBackfillStep({ job: job(), mailbox: mailbox() });
    expect(result.hasMore).toBe(true);
    expect(updates.status).toBe("running");
    expect(updates.page_cursor).toBe("page-2");
  });

  it("finishes when the provider runs out of pages", async () => {
    listed = [{ ids: ["m1"], next: null, estimate: 1 }];
    sortResult = { ...sortResult, processed: 1, sorted: 1 };

    const result = await runBackfillStep({ job: job(), mailbox: mailbox() });

    expect(result.hasMore).toBe(false);
    expect(updates.status).toBe("completed");
    expect(updates.finished_at).toBeTruthy();
    // The mailbox is only "ready" once the catch-up is done.
    expect(mailboxUpdates.onboarding_state).toBe("ready");
  });

  it("accumulates counters across pages", async () => {
    sortResult = {
      processed: 2, sorted: 1, needsReview: 1, skipped: 0, failed: 0, duplicates: 0,
    };
    await runBackfillStep({
      job: job({ processed: 10, sorted: 7, needs_review: 3, status: "running" }),
      mailbox: mailbox(),
    });

    expect(updates.processed).toBe(12);
    expect(updates.sorted).toBe(8);
    expect(updates.needs_review).toBe(4);
  });

  /** A webhook may already have filed a message; the bar must not stall. */
  it("counts messages live sorting already handled as progress", async () => {
    sortResult = {
      processed: 0, sorted: 0, needsReview: 0, skipped: 0, failed: 0, duplicates: 2,
    };
    await runBackfillStep({ job: job(), mailbox: mailbox() });
    expect(updates.processed).toBe(2);
  });

  it("keeps the first estimate so the bar does not jump around", async () => {
    await runBackfillStep({
      job: job({ total_estimated: 120, status: "running" }),
      mailbox: mailbox(),
    });
    // The provider's later estimates drift; ignore them.
    expect(updates.total_estimated).toBe(120);
  });

  it("takes an estimate from the first page when it has none", async () => {
    await runBackfillStep({ job: job(), mailbox: mailbox() });
    expect(updates.total_estimated).toBe(120);
  });

  it("marks a queued job as started", async () => {
    await runBackfillStep({ job: job({ status: "queued" }), mailbox: mailbox() });
    expect(updates.started_at).toBeTruthy();
  });

  it("completes cleanly on an empty window", async () => {
    listed = [{ ids: [], next: null, estimate: 0 }];
    const result = await runBackfillStep({ job: job(), mailbox: mailbox() });
    expect(result.hasMore).toBe(false);
    expect(updates.status).toBe("completed");
  });
});

describe("toProgress", () => {
  it("reports a percentage against the estimate", () => {
    expect(toProgress(job({ processed: 30, total_estimated: 120 })).percent).toBe(25);
  });

  /** An estimate is only ever approximate, so never promise 100 early. */
  it("never shows 100 percent until the job is actually done", () => {
    expect(
      toProgress(job({ processed: 200, total_estimated: 120, status: "running" })).percent,
    ).toBe(99);
  });

  it("shows 100 when complete", () => {
    expect(toProgress(job({ status: "completed", processed: 5 })).percent).toBe(100);
  });

  it("shows nothing rather than dividing by zero", () => {
    expect(toProgress(job()).percent).toBe(0);
  });

  it("never exceeds the count already processed when the estimate was low", () => {
    const progress = toProgress(job({ processed: 200, total_estimated: 10 }));
    expect(progress.totalEstimated).toBe(200);
  });

  it("carries the counts the user actually reads", () => {
    const progress = toProgress(
      job({ processed: 10, sorted: 7, needs_review: 2, skipped: 1, failed: 0 }),
    );
    expect(progress).toMatchObject({
      processed: 10, sorted: 7, needsReview: 2, skipped: 1, failed: 0,
      windowDays: 14,
    });
  });
});
