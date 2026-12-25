import "server-only";

import { inngest, messagesSort } from "@/inngest/client";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { notifyNeedsReauth } from "@/lib/mailboxes/notify";
import type { Mailbox } from "@/lib/db/types";

/**
 * What the poller reports, handled exactly as a Gmail or Outlook webhook is:
 * nothing is classified here, the ids go onto the same queue, and the same
 * sortBatch function files them. Batches of twenty, as syncMailbox uses.
 */

const SORT_BATCH = 20;

async function loadImapMailbox(mailboxId: string): Promise<Mailbox | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .eq("provider", "imap")
    .maybeSingle<Mailbox>();
  return data ?? null;
}

export async function queueImapChanges(
  mailboxId: string,
  messageIds: string[],
): Promise<{ queued: number }> {
  const mailbox = await loadImapMailbox(mailboxId);
  // Paused, disconnected or gone: acknowledge and drop. The poller only
  // polls active mailboxes, so this is a race, not a fault.
  if (!mailbox || mailbox.status !== "active" || !mailbox.sort_enabled) {
    return { queued: 0 };
  }

  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return { queued: 0 };

  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += SORT_BATCH) batches.push(ids.slice(i, i + SORT_BATCH));

  await inngest.send(
    batches.map((batch) =>
      messagesSort.create({ mailboxId: mailbox.id, messageIds: batch, source: "live" }),
    ),
  );
  return { queued: ids.length };
}

/**
 * The app password stopped working. Same outcome as an OAuth grant being
 * revoked: sorting pauses, the mailbox shows Reconnect, and the owner gets
 * one email. Idempotent — the poller re-sends until this has happened.
 */
export async function markImapNeedsReauth(mailboxId: string, reason: string): Promise<void> {
  const mailbox = await loadImapMailbox(mailboxId);
  if (!mailbox || mailbox.status === "needs_reauth" || mailbox.status === "disconnected") return;

  const db = createAdminSupabase();
  await db
    .from("mailboxes")
    .update({
      status: "needs_reauth",
      sort_enabled: false,
      last_error: reauthMessage(reason),
    })
    .eq("id", mailboxId);

  await notifyNeedsReauth(mailboxId).catch((error) => console.error("[reauth notice]", error));
}

function reauthMessage(reason: string): string {
  switch (reason) {
    case "account_locked":
      return "Your mail provider is blocking sign-ins to this account. Sign in on the web, then add a new app password.";
    case "imap_disabled":
      return "IMAP access is turned off for this account. Turn it on, then add a new app password.";
    default:
      return "The app password stopped working. Add a new one to resume sorting.";
  }
}
