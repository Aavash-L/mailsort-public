import { NonRetriableError } from "inngest";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { ProviderError } from "@/lib/providers/errors";
import { sortMessages } from "@/lib/sorting/sort";
import {
  activeMailboxes,
  collectChanges,
  recentMessageIds,
  readButUndecidedIds,
} from "@/lib/sorting/delta";
import { ensureSubscription, recordRenewFailure } from "@/lib/sorting/subscriptions";
import { detectCorrections } from "@/lib/learning/corrections";
import { reconcileFolders } from "@/lib/folders/reconcile";
import { profileMailboxFolders } from "@/lib/folders/profile";
import {
  cron,
  foldersProfile,
  inngest,
  mailboxChanged,
  mailboxSubscribe,
  messagesSort,
  PER_MAILBOX,
  SORT_CONCURRENCY,
} from "./client";
import { billingFor } from "@/lib/billing/stripe";
import { backfillWindowDays } from "@/lib/billing/plans";
import type { Mailbox } from "@/lib/db/types";

/** Batch size for a fan-out. Small enough that one failure loses little. */
const SORT_BATCH = 20;

/** How far back this mailbox's plan allows us to look. */
async function catchUpDays(mailbox: Mailbox): Promise<number> {
  const billing = await billingFor(mailbox.org_id);
  return backfillWindowDays(billing?.plan);
}

async function loadMailbox(mailboxId: string): Promise<Mailbox> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();

  if (!data) {
    // A deleted mailbox is not a transient problem; stop rather than retry.
    throw new NonRetriableError(`Mailbox ${mailboxId} no longer exists`);
  }
  return data;
}

/**
 * Works out what changed and fans the work out. Runs one at a time per
 * mailbox so two notifications cannot advance the delta cursor concurrently.
 */
export const syncMailbox = inngest.createFunction(
  {
    id: "sync-mailbox",
    name: "Sync a mailbox and queue its changes",
    triggers: [mailboxChanged],
    concurrency: PER_MAILBOX,
    retries: 3,
  },
  async ({ event, step }) => {
    const mailbox = await step.run("load-mailbox", () =>
      loadMailbox(event.data.mailboxId),
    );

    if (!mailbox.sort_enabled || mailbox.status !== "active") {
      return { skipped: "sorting is off for this mailbox" };
    }

    // services/imap-poller owns an IMAP mailbox's cursor and reports its
    // changes straight onto the sort queue. A second reader here would race it.
    if (mailbox.provider === "imap") {
      return { skipped: "polled by imap-poller" };
    }

    const changes = await step.run("collect-changes", async () => {
      try {
        return await collectChanges(mailbox);
      } catch (error) {
        if (error instanceof ProviderError && error.needsReauth) {
          throw new NonRetriableError(error.message);
        }
        throw error;
      }
    });

    /**
     * Their mailbox is the source of truth for what folders exist. A folder
     * made or renamed in Outlook or Gmail is picked up here, so the
     * classifier can file into it; one deleted there stops being offered.
     * Read-only against the account — nothing of theirs is renamed, moved or
     * removed.
     *
     * Only on the sweep and on approval, never on a webhook: a busy mailbox
     * fires one of those per message, and re-listing every folder each time
     * would be a provider call per incoming email to notice something that
     * changes a few times a year. The sweep's quarter hour is soon enough.
     */
    if (event.data.reason !== "webhook") {
      const folders = await step.run("reconcile-folders", () =>
        reconcileFolders(mailbox),
      );

      // A brand new folder is worth understanding before mail lands near it.
      if (folders.added.length > 0) {
        await step.sendEvent(
          "profile-new-folders",
          foldersProfile.create({ mailboxId: mailbox.id }),
        );
      }
    }

    // A message that moved out of where we filed it is the user telling us we
    // got it wrong. Notice it before sorting anything new.
    if (changes.changes.length > 0) {
      await step.run("detect-corrections", () =>
        detectCorrections({ mailbox, changes: changes.changes }),
      );
    }

    // The provider refused our cursor. Re-list a bounded window rather than
    // quietly deciding nothing happened.
    const listed = changes.expired || changes.uninitialised
      ? await step.run("recover-by-listing", () => recentMessageIds(mailbox))
      : changes.messageIds;

    /**
     * Mail that has been opened since we last looked, on a mailbox with no
     * cursor to tell us so.
     *
     * Sorting after reading depends on the provider reporting that a message
     * was opened, and that report only exists as a delta change. With no
     * subscription there is no cursor and no report, so the sweep would see
     * a held message exactly once — while it was still inside the 48-hour
     * recovery window — and never again. Someone opening a five-day-old
     * message and waiting for it to file waits forever.
     *
     * Only for the mailboxes that actually need it: sorting as mail arrives
     * never holds anything, so there is nothing to come back for.
     */
    const reopened =
      changes.uninitialised && mailbox.sort_after_read
        ? await step.run("catch-up-on-read-mail", async () =>
            readButUndecidedIds(mailbox, await catchUpDays(mailbox)),
          )
        : [];

    const messageIds = [...new Set([...listed, ...reopened])];

    if (messageIds.length === 0) {
      return { changed: 0, recovered: changes.expired };
    }

    const batches: string[][] = [];
    for (let i = 0; i < messageIds.length; i += SORT_BATCH) {
      batches.push(messageIds.slice(i, i + SORT_BATCH));
    }

    await step.sendEvent(
      "queue-sorting",
      batches.map((ids) =>
        messagesSort.create({
          mailboxId: mailbox.id,
          messageIds: ids,
          source: "live",
        }),
      ),
    );

    return { changed: messageIds.length, batches: batches.length };
  },
);

/** The only function that moves mail. */
export const sortBatch = inngest.createFunction(
  {
    id: "sort-batch",
    name: "Sort a batch of messages",
    triggers: [messagesSort],
    concurrency: SORT_CONCURRENCY,
    retries: 3,
  },
  async ({ event, step }) => {
    const mailbox = await step.run("load-mailbox", () =>
      loadMailbox(event.data.mailboxId),
    );

    if (!mailbox.sort_enabled || mailbox.status !== "active") {
      return { skipped: "sorting is off for this mailbox" };
    }

    // Not wrapped in step.run: sortMessages is itself idempotent per message
    // and a retry of the whole batch would re-do work the unique index has
    // already settled.
    try {
      return await sortMessages({
        mailbox,
        messageIds: event.data.messageIds,
        batchId: event.data.batchId ?? null,
        source: event.data.source ?? "live",
      });
    } catch (error) {
      if (error instanceof ProviderError && error.needsReauth) {
        throw new NonRetriableError(error.message);
      }
      throw error;
    }
  },
);

/**
 * Reads what each folder actually holds and writes it down. Deliberately a
 * separate job: it is cheap but not free, it is never on the path that moves
 * mail, and a failure here costs sharper classification, not a sorted inbox.
 */
export const profileFolders = inngest.createFunction(
  {
    id: "profile-folders",
    name: "Learn what a mailbox's folders hold",
    triggers: [foldersProfile],
    concurrency: PER_MAILBOX,
    retries: 1,
  },
  async ({ event, step }) => {
    const mailbox = await step.run("load-mailbox", () =>
      loadMailbox(event.data.mailboxId),
    );
    if (mailbox.status !== "active") return { skipped: "mailbox is not connected" };

    return step.run("profile", () => profileMailboxFolders(mailbox));
  },
);

export const subscribeMailbox = inngest.createFunction(
  {
    id: "subscribe-mailbox",
    name: "Create or renew a push subscription",
    triggers: [mailboxSubscribe],
    concurrency: PER_MAILBOX,
    retries: 2,
  },
  async ({ event, step }) => {
    const mailbox = await step.run("load-mailbox", () =>
      loadMailbox(event.data.mailboxId),
    );

    return step.run("subscribe", async () => {
      try {
        const subscription = await ensureSubscription(mailbox);
        return {
          subscribed: !!subscription,
          expiresAt: subscription?.expires_at ?? null,
        };
      } catch (error) {
        await recordRenewFailure(mailbox.id, error);
        throw error;
      }
    });
  },
);

/**
 * Gmail's watch lasts seven days and Graph's under three, so renewal runs
 * daily with a wide margin: one failed run must never be the reason a mailbox
 * goes quiet.
 */
export const renewSubscriptions = inngest.createFunction(
  {
    id: "renew-subscriptions",
    name: "Renew expiring push subscriptions",
    triggers: [cron("0 */6 * * *")],
  },
  async ({ step }) => {
    const mailboxes = await step.run("list-active", activeMailboxes);

    if (mailboxes.length > 0) {
      await step.sendEvent(
        "queue-renewals",
        mailboxes.map((mailbox) =>
          mailboxSubscribe.create({ mailboxId: mailbox.id }),
        ),
      );
    }

    // Housekeeping runs whether or not a mailbox is connected. An org with an
    // expired invitation and no mailbox is exactly the case an early return
    // would skip forever.
    const expired = await step.run("expire-stale-invitations", async () => {
      const db = createAdminSupabase();
      const { data } = await db.rpc("expire_stale_invitations");
      return data ?? 0;
    });

    // Rate-limit windows are write-heavy and read-once. Nothing consults a
    // window that has passed, so yesterday's rows are pure table bloat.
    const swept = await step.run("sweep-rate-limits", async () => {
      const db = createAdminSupabase();
      const { data } = await db.rpc("sweep_rate_limits");
      return data ?? 0;
    });

    // An account that never proved its address is litter, and on the free
    // Supabase tier it is litter that counts against row limits.
    const unverified = await step.run("purge-unverified-accounts", async () => {
      const db = createAdminSupabase();
      const { data } = await db.rpc("purge_unverified_accounts", { p_days: 7 });
      return data ?? 0;
    });

    return { renewed: mailboxes.length, expired, swept, unverified };
  },
);

/**
 * The safety net. Push notifications get dropped — a subscription lapses, a
 * deploy misses a delivery, Pub/Sub gives up — so every active mailbox is
 * swept regardless. Cheap, because already-decided messages are filtered out
 * before any model call.
 */
export const sweepMailboxes = inngest.createFunction(
  {
    id: "sweep-mailboxes",
    name: "Catch anything the webhooks missed",
    triggers: [cron("*/15 * * * *")],
  },
  async ({ step }) => {
    const mailboxes = await step.run("list-active", activeMailboxes);

    if (mailboxes.length === 0) return { swept: 0 };

    await step.sendEvent(
      "queue-sweeps",
      mailboxes.map((mailbox) =>
        mailboxChanged.create({ mailboxId: mailbox.id, reason: "sweep" }),
      ),
    );

    return { swept: mailboxes.length };
  },
);

export const sortingFunctions = [
  syncMailbox,
  sortBatch,
  profileFolders,
  subscribeMailbox,
  renewSubscriptions,
  sweepMailboxes,
];
