import { comparablePath } from "@/lib/providers/path";
import type { Mailbox } from "@/lib/db/types";
import type { MessageMetadata } from "@/lib/providers/types";

/**
 * Why a message is being left alone *for now*.
 *
 * A held message gets no decision row, so it is not settled: the next change
 * to it — the user opening it, say — brings it back through the same sorter.
 * That is the whole mechanism behind "sort after I've read it". Gmail reports
 * a read as the UNREAD label coming off; Graph reports it as an update to the
 * message. Both already arrive as changes.
 */
export type HoldReason = "outside_window" | "unread" | "not_in_inbox";

/**
 * Passive sorting reacts to mail as it arrives; a re-sort is somebody
 * standing at the button asking for the pile in front of them to be filed
 * now. The two want different things from an unread message, so the caller
 * says which it is.
 */
export type SortMode = "passive" | "resort";

export function isInInbox(message: Pick<MessageMetadata, "folderIds" | "folderPaths">): boolean {
  return (
    message.folderIds.includes("INBOX") ||
    message.folderPaths.some((path) => comparablePath(path) === "inbox")
  );
}

export function holdReason(
  message: Pick<MessageMetadata, "receivedAt" | "isUnread" | "folderIds" | "folderPaths">,
  mailbox: Pick<Mailbox, "sort_after_read">,
  params: { now: Date; windowDays: number; mode?: SortMode },
): HoldReason | null {
  // The promise is that nothing older than the plan's catch-up window is ever
  // touched. A label change on a two-year-old message still arrives as a
  // change, and so does opening an old unread one, so this is checked on
  // every path rather than only when listing a backfill. It holds for a
  // re-sort too: the button files the inbox, it does not widen the window.
  const oldest = params.now.getTime() - params.windowDays * 86_400_000;
  if (message.receivedAt.getTime() < oldest) return "outside_window";

  if (params.mode === "resort") {
    // "Sort my inbox" means the inbox. Mail the person has already filed
    // themselves is where they put it, and re-filing it would undo that —
    // so this applies whether or not they sort after reading.
    if (!isInInbox(message)) return "not_in_inbox";
    // Unread is deliberately *not* a hold here. Waiting for mail to be read
    // is what passive sorting does; someone who presses the button is
    // asking for the unread pile to be filed, which is the whole point.
    return null;
  }

  if (mailbox.sort_after_read) {
    if (message.isUnread) return "unread";
    // Read and already moved somewhere by the person themselves: that was
    // their decision, and filing it again would undo it.
    if (!isInInbox(message)) return "not_in_inbox";
  }

  return null;
}
