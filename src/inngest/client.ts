import { Inngest, cron, eventType } from "inngest";
import { z } from "zod";

/**
 * Every background job goes through here. Webhooks only ever publish an
 * event — they never classify inline — so a slow model call can never hold a
 * provider's notification socket open or cause a redelivery storm.
 *
 * Events carry Zod schemas, so a malformed payload is rejected when it is
 * sent rather than surfacing as a confusing failure inside a worker.
 */

/** Something changed in a mailbox; work out what and fan out the sorting. */
export const mailboxChanged = eventType("mailsort/mailbox.changed", {
  schema: z.object({
    mailboxId: z.string().uuid(),
    reason: z.enum(["webhook", "sweep", "confirm", "manual"]),
  }),
});

/** Sort a specific batch of messages. The only path that touches mail. */
export const messagesSort = eventType("mailsort/messages.sort", {
  schema: z.object({
    mailboxId: z.string().uuid(),
    messageIds: z.array(z.string()).min(1),
    batchId: z.string().uuid().nullish(),
    // No .default(): Inngest requires input and output types to match.
    source: z.enum(["live", "backfill"]).optional(),
  }),
});

/**
 * Learn what a mailbox's folders hold. Background work: the sorter files
 * perfectly well without it, the descriptions only make it sharper.
 */
export const foldersProfile = eventType("mailsort/folders.profile", {
  schema: z.object({ mailboxId: z.string().uuid() }),
});

/** Create or renew the provider push subscription for one mailbox. */
export const mailboxSubscribe = eventType("mailsort/mailbox.subscribe", {
  schema: z.object({ mailboxId: z.string().uuid() }),
});

/** Run one page of a mailbox's 14-day catch-up. */
export const backfillRun = eventType("mailsort/backfill.run", {
  // The mailbox travels with the job because concurrency keys on it. Without
  // it the key resolved to nothing and the limit did not apply at all.
  schema: z.object({ jobId: z.string().uuid(), mailboxId: z.string().uuid() }),
});

export const inngest = new Inngest({
  id: "mailsort",
  eventKey: process.env.INNGEST_EVENT_KEY,
  /**
   * Stated outright rather than inferred.
   *
   * Left to itself the SDK decides from NODE_ENV, which is not "production"
   * on Cloudflare Workers — so a deployed build quietly ran in dev mode,
   * tried to reach a dev server on localhost, and registered nothing. Every
   * background job would have failed silently: no sorting, no backfill, no
   * renewals, and no error anywhere pointing at why.
   */
  isDev: process.env.INNGEST_DEV === "1" || process.env.INNGEST_DEV === "true",
});

export { cron };

/**
 * Providers rate limit per user, so the mailbox is the unit that matters.
 * One delta pass at a time per mailbox also keeps the stored cursor from
 * being advanced by two runs at once.
 */
/**
 * One pass over a mailbox at a time — across every function, not each one
 * separately.
 *
 * Inngest scopes concurrency to a single function by default, so the backfill
 * and the live sync each ran one-at-a-time and cheerfully ran on top of each
 * other. On Outlook that corrupts both: a move mints a new message id, so the
 * second pass is holding ids the first has already invalidated, and Graph
 * answers "the specified object was not found in the store". Sharing the key
 * at environment scope is what actually serialises them.
 */
export const PER_MAILBOX = {
  limit: 1,
  scope: "env",
  key: 'event.data.mailboxId + "-pass"',
} as const;

/** Sorting can run a few messages at once without upsetting a provider. */
export const SORT_CONCURRENCY = {
  limit: 3,
  key: "event.data.mailboxId",
} as const;
