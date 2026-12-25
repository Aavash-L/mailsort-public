import { createHash, randomUUID } from "node:crypto";
import { ProviderError } from "@/lib/providers/errors";
import type { MailAdapter } from "@/lib/providers/types";
import type { MainApp } from "./main-app";
import type { ImapStore, PollableMailbox } from "./store";

/**
 * Polls each connected IMAP inbox every two minutes, in place of the
 * webhooks Gmail and Outlook send.
 *
 * - Staggered: each mailbox gets a fixed offset inside the interval from a
 *   hash of its id, so a hundred mailboxes do not all log in on the same
 *   second after a deploy.
 * - Never overlapping: an in-process set stops a slow poll being started
 *   again, and a lease row stops a second instance (a rolling deploy) doing
 *   the same.
 * - Backing off: consecutive failures double the wait, capped at an hour.
 *   Refused logins are counted separately (see Mailboxes); the fifth marks
 *   the mailbox needs_reauth, and the store stops offering it here.
 */

export interface PollerOptions {
  store: Pick<ImapStore, "pollable" | "claimLease" | "releaseLease" | "cursor" | "recordPoll">;
  adapterFor: (mailboxId: string) => Promise<Pick<MailAdapter, "deltaSync">>;
  mainApp: Pick<MainApp, "reportChanges">;
  instanceId: string;
  intervalMs?: number;
  tickMs?: number;
  concurrency?: number;
  maxBackoffMs?: number;
  now?: () => number;
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

export type PollOutcome = "polled" | "skipped" | "failed";

interface Schedule {
  nextAt: number;
  failures: number;
}

/** Longer than any sane poll, so a crashed holder's lease lapses on its own. */
export const LEASE_MS = 5 * 60 * 1000;

export class Poller {
  private readonly schedule = new Map<string, Schedule>();
  private readonly running = new Map<string, Promise<PollOutcome>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(private readonly options: PollerOptions) {}

  private get interval() {
    return this.options.intervalMs ?? 120_000;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? 5_000);
    void this.tick();
  }

  /** Stops scheduling and waits for polls already in flight. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled(this.running.values());
  }

  /** Mailboxes with a poll in progress right now. */
  get inFlight(): number {
    return this.running.size;
  }

  /** Where in the interval a mailbox's polls land. Stable per mailbox. */
  offsetFor(mailboxId: string): number {
    const hash = createHash("sha256").update(mailboxId).digest();
    return hash.readUInt32BE(0) % this.interval;
  }

  /** One pass: start every due poll, up to the concurrency limit. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      let mailboxes: PollableMailbox[];
      try {
        mailboxes = await this.options.store.pollable();
      } catch (error) {
        this.options.log?.("could not list mailboxes", { error: String(error) });
        return;
      }

      const present = new Set(mailboxes.map((m) => m.id));
      for (const id of this.schedule.keys()) if (!present.has(id)) this.schedule.delete(id);

      const now = this.now();
      const limit = this.options.concurrency ?? 4;
      for (const mailbox of mailboxes) {
        let entry = this.schedule.get(mailbox.id);
        if (!entry) {
          entry = { nextAt: now + this.offsetFor(mailbox.id), failures: 0 };
          this.schedule.set(mailbox.id, entry);
        }
        if (entry.nextAt > now || this.running.has(mailbox.id)) continue;
        if (this.running.size >= limit) break;

        void this.startPoll(mailbox);
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Starts a poll unless one is already running for this mailbox, in which
   * case the caller gets "skipped" and nothing is fetched or reported twice.
   */
  startPoll(mailbox: PollableMailbox): Promise<PollOutcome> {
    if (this.running.has(mailbox.id)) return Promise.resolve("skipped");
    const poll = this.poll(mailbox).finally(() => this.running.delete(mailbox.id));
    this.running.set(mailbox.id, poll);
    return poll;
  }

  private async poll(mailbox: PollableMailbox): Promise<PollOutcome> {
    const { store } = this.options;
    const entry = this.schedule.get(mailbox.id) ?? { nextAt: 0, failures: 0 };
    this.schedule.set(mailbox.id, entry);

    // Unique per poll, not per instance: a lease this instance already holds
    // must not let a second poll of its own through either.
    const holder = `${this.options.instanceId}:${randomUUID()}`;
    let claimed = false;
    try {
      claimed = await store.claimLease(mailbox.id, mailbox.orgId, holder, LEASE_MS);
      if (!claimed) {
        // Another instance is on it. Try again next interval.
        entry.nextAt = this.now() + this.interval;
        return "skipped";
      }

      const cursor = await store.cursor(mailbox.id);
      const adapter = await this.options.adapterFor(mailbox.id);
      const result = await adapter.deltaSync(cursor);

      const ids = [
        ...new Set(result.changes.filter((c) => c.changeType !== "deleted").map((c) => c.messageId)),
      ];
      // Handed over before the cursor moves: if the Worker is unreachable,
      // the same messages are reported again next time rather than lost.
      if (ids.length) await this.options.mainApp.reportChanges(mailbox.id, ids);

      if (result.cursor.kind !== "imap") throw new Error("IMAP adapter returned a non-IMAP cursor");
      await store.recordPoll(mailbox.id, { ok: true, cursor: result.cursor });
      if (result.expired) this.options.log?.("inbox resynced after UIDVALIDITY change", { mailboxId: mailbox.id });

      entry.failures = 0;
      entry.nextAt = this.now() + this.interval;
      return "polled";
    } catch (error) {
      entry.failures++;
      const retryAfter = error instanceof ProviderError ? error.retryAfterMs : undefined;
      const backoff = Math.min(
        this.interval * 2 ** entry.failures,
        this.options.maxBackoffMs ?? 60 * 60 * 1000,
      );
      entry.nextAt = this.now() + Math.max(backoff, retryAfter ?? 0);

      const code = error instanceof ProviderError ? error.code : "unknown";
      this.options.log?.("poll failed", { mailboxId: mailbox.id, code, failures: entry.failures });
      await store
        .recordPoll(mailbox.id, { ok: false, error: code })
        .catch(() => undefined);
      return "failed";
    } finally {
      if (claimed) await store.releaseLease(mailbox.id, holder).catch(() => undefined);
    }
  }
}
