import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { cursorFor, saveCursor } from "./subscriptions";
import type { DeltaChange } from "@/lib/providers/types";
import type { Mailbox, ProviderSubscription } from "@/lib/db/types";

/**
 * Reads what changed since the stored cursor and reports the message ids that
 * need sorting. Deliberately does not sort them: the caller enqueues one job
 * per batch, so a slow classification never holds a webhook open.
 */

/**
 * A change stripped to what survives JSON. Inngest serialises whatever a step
 * returns, so a Date on the way out comes back as a string; carrying only
 * these three fields keeps the boundary honest.
 */
export interface ChangeSummary {
  messageId: string;
  changeType: DeltaChange["changeType"];
  folderIds: string[];
}

export interface DeltaOutcome {
  messageIds: string[];
  /** So callers can spot user moves as well as new mail. */
  changes: ChangeSummary[];
  /** The provider refused our cursor; the caller must re-list a window. */
  expired: boolean;
  /** No subscription row yet, so there is nothing to sync from. */
  uninitialised: boolean;
}

export async function collectChanges(mailbox: Mailbox): Promise<DeltaOutcome> {
  const db = createAdminSupabase();

  const { data: subscription } = await db
    .from("provider_subscriptions")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .maybeSingle<ProviderSubscription>();

  if (!subscription) {
    return { messageIds: [], changes: [], expired: false, uninitialised: true };
  }

  const adapter = adapterForMailbox(mailbox);
  const result = await adapter.deltaSync(cursorFor(subscription));

  // Save the cursor even when the provider told us it had expired: the new
  // one is still the best starting point for next time.
  await saveCursor(mailbox.id, result.cursor);

  const ids = new Set<string>();
  for (const change of result.changes) {
    // A deletion is not something to file, and the move that follows it is
    // reported separately in the destination folder's own delta.
    if (change.changeType === "deleted") continue;
    ids.add(change.messageId);
  }

  return {
    messageIds: [...ids],
    changes: result.changes.map((change) => ({
      messageId: change.messageId,
      changeType: change.changeType,
      folderIds: change.folderIds,
    })),
    expired: result.expired,
    uninitialised: false,
  };
}

/**
 * The fallback when a cursor has aged out: re-list a bounded window instead of
 * pretending nothing changed. Already-decided messages are filtered out by the
 * sorter, so this is cheap even when it overlaps.
 */
export async function recentMessageIds(
  mailbox: Mailbox,
  windowHours = 48,
  cap = 200,
): Promise<string[]> {
  const adapter = adapterForMailbox(mailbox);
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const ids: string[] = [];
  let pageToken: string | null = null;

  while (ids.length < cap) {
    const page = await adapter.listMessages({
      since,
      pageToken,
      pageSize: Math.min(100, cap - ids.length),
    });
    for (const message of page.messages) {
      if (ids.length >= cap) break;
      ids.push(message.id);
    }
    pageToken = page.nextPageToken;
    if (!pageToken) break;
  }

  return ids;
}

/**
 * Mail the person has opened that we are still holding.
 *
 * A mailbox that sorts after reading leaves an unread message with no
 * decision row, and waits for the provider to report that it has been
 * opened. That report arrives as a delta change — which needs a cursor,
 * which needs a subscription. Without push there is no subscription, no
 * cursor, and so no event: the sweep falls back to listing recent mail, and
 * anything read after it ages out of that window is held forever. Somebody
 * opens a message, waits for it to file, and nothing ever happens.
 *
 * Asking the provider directly for *read* mail closes that hole. The set is
 * small — it is the mail someone has actually opened, not their whole inbox —
 * and the sorter drops everything already decided, so in the steady state
 * this costs one listing call and nothing else.
 *
 * Scoped to the inbox, which is the whole point and was the bug when this
 * first shipped. Sent mail is read. Archived mail is read. Every message we
 * have already filed is read. Listing the mailbox at large spent the cap on
 * thousands of messages that were never candidates, and the handful still
 * waiting in the inbox came back a few per hour instead of all at once.
 *
 * The cap counts messages still needing a decision rather than messages
 * seen, so read mail that legitimately stays in the inbox cannot pile up
 * until it hides the one message that was opened a minute ago.
 */
export async function readButUndecidedIds(
  mailbox: Mailbox,
  windowDays: number,
  cap = 200,
  maxPages = 20,
): Promise<string[]> {
  const adapter = adapterForMailbox(mailbox);
  const db = createAdminSupabase();
  const since = new Date(Date.now() - windowDays * 86_400_000);

  const ids: string[] = [];
  let pageToken: string | null = null;
  let pages = 0;

  while (ids.length < cap && pages < maxPages) {
    const page = await adapter.listMessages({
      since,
      pageToken,
      isRead: true,
      inboxOnly: true,
      pageSize: 100,
    });
    pages++;

    const candidates = page.messages.map((m) => m.id);
    if (candidates.length > 0) {
      /**
       * Drop what is already settled before counting against the cap.
       *
       * Counting listed messages instead of undecided ones is a slow leak:
       * read mail that stays in the inbox — waiting in Review, or genuinely
       * matching nothing — accumulates, and once there is more of it than
       * the cap, the newest page is entirely old news and a message opened
       * today never gets looked at. Filtering here means a full inbox costs
       * more listing calls rather than silently going blind.
       */
      const { data: decided } = await db
        .from("email_decisions")
        .select("provider_message_id")
        .eq("mailbox_id", mailbox.id)
        .in("provider_message_id", candidates)
        .returns<Array<{ provider_message_id: string }>>();

      const settled = new Set((decided ?? []).map((row) => row.provider_message_id));
      for (const id of candidates) {
        if (ids.length >= cap) break;
        if (!settled.has(id)) ids.push(id);
      }
    }

    pageToken = page.nextPageToken;
    if (!pageToken) break;
  }

  return ids;
}

/** Mailboxes that should be sorting right now. */
export async function activeMailboxes(): Promise<Mailbox[]> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("mailboxes")
    .select("*")
    .eq("status", "active")
    .eq("sort_enabled", true)
    .returns<Mailbox[]>();
  return data ?? [];
}

export async function mailboxByAddress(
  emailAddress: string,
): Promise<Mailbox | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("mailboxes")
    .select("*")
    .eq("email_address", emailAddress.toLowerCase())
    .eq("status", "active")
    .limit(1)
    .returns<Mailbox[]>();
  return data?.[0] ?? null;
}

export async function mailboxBySubscriptionId(
  subscriptionId: string,
): Promise<Mailbox | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("provider_subscriptions")
    .select("mailbox_id, mailboxes!inner(*)")
    .eq("subscription_id", subscriptionId)
    .maybeSingle<{ mailbox_id: string; mailboxes: Mailbox }>();
  return data?.mailboxes ?? null;
}
