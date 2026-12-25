import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BACKFILL_PAGE_SIZE } from "@/lib/sorting/backfill";

/**
 * A backfill page is bounded by the host, not by anything about mail.
 *
 * Cloudflare allows 50 subrequests per request on the free plan, and each
 * message costs roughly five: metadata, a model call when rules and cache
 * cannot settle it, the move, the decision row, the sender cache. A page of
 * 25 therefore died a third of the way through — four messages sorted,
 * counters never written, the job stuck at "running" and a progress bar
 * frozen at zero with mail visibly moving in the mailbox behind it.
 */
const SUBREQUESTS_PER_MESSAGE = 5;
const PAID_PLAN_BUDGET = 10_000;
/** Loading the job, the mailbox, the plan, and writing progress back. */
const FIXED_OVERHEAD = 10;

describe("backfill page size", () => {
  it("fits inside the subrequest budget of the plan we run on", () => {
    const worstCase = FIXED_OVERHEAD + BACKFILL_PAGE_SIZE * SUBREQUESTS_PER_MESSAGE;
    expect(
      worstCase,
      `a page of ${BACKFILL_PAGE_SIZE} needs about ${worstCase} subrequests, ` +
        `over the ${PAID_PLAN_BUDGET} the paid plan allows`,
    ).toBeLessThanOrEqual(PAID_PLAN_BUDGET);
  });

  it("can be raised by configuration once the budget is bigger", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/lib/sorting/backfill.ts"),
      "utf8",
    );
    expect(source).toContain("process.env.BACKFILL_PAGE_SIZE");
  });
});

describe("one pass per mailbox", () => {
  /**
   * Inngest scopes concurrency per function unless told otherwise, so the
   * backfill and the live sync each ran one-at-a-time and still ran on top of
   * each other. On Outlook a move mints a new message id, so the second pass
   * acts on ids the first has invalidated.
   */
  it("serialises across functions, not just within one", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/inngest/client.ts"),
      "utf8",
    );
    const block = source.slice(source.indexOf("export const PER_MAILBOX"));
    expect(block).toMatch(/scope:\s*"env"/);
    expect(block).toMatch(/limit:\s*1/);
  });

  it("keys on something the backfill event actually carries", () => {
    const client = readFileSync(
      path.resolve(__dirname, "../../src/inngest/client.ts"),
      "utf8",
    );
    const event = client.slice(client.indexOf("export const backfillRun"));
    expect(event.slice(0, 400)).toContain("mailboxId");
  });
});
