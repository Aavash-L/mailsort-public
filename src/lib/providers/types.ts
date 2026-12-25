import type { MailProvider } from "@/lib/db/types";

/**
 * One interface, two mailbox models. Gmail labels a message and archives it;
 * Outlook physically moves it between folders. Everything above this file
 * works in terms of folder *paths* and never learns the difference.
 *
 * Designed so an IMAP adapter slots in later: nothing here mentions labels,
 * history ids or delta links outside the opaque cursor.
 */

export interface MailboxAddress {
  email: string;
  name: string | null;
}

/**
 * Deliberately no body, snippet or attachment content. This is the complete
 * set of facts the classifier is allowed to see about a message.
 */
export interface MessageMetadata {
  id: string;
  threadId: string | null;
  from: MailboxAddress;
  to: string[];
  subject: string | null;
  receivedAt: Date;
  /** Provider-native ids: Gmail label ids, or the Outlook parent folder id. */
  folderIds: string[];
  /** Set when the adapter can resolve paths cheaply; otherwise empty. */
  folderPaths: string[];
  /** List-Id or List-Unsubscribe presence — a strong newsletter signal. */
  listId: string | null;
  hasAttachments: boolean;
  isUnread: boolean;
  /**
   * The provider's own preview string (Gmail `snippet`, Graph `bodyPreview`),
   * capped. Present ONLY when a caller passes includeBodyPreview, and only
   * ever to give the classifier context — it is never written to the database
   * and never logged. Absent otherwise.
   */
  bodyPreview?: string;
}

export interface MessageRef {
  id: string;
  threadId: string | null;
  /** Populated when the provider returns metadata for free while listing. */
  metadata?: MessageMetadata;
}

export interface ListMessagesOptions {
  /** Inclusive lower bound on receipt time. The 14-day window. */
  since?: Date;
  until?: Date;
  pageToken?: string | null;
  pageSize?: number;
  /** Restrict to one provider folder. Omit for the whole mailbox. */
  folderId?: string;
  /**
   * Restrict to mail that has, or has not, been opened. Asked for by the
   * sweep on a mailbox that sorts after reading: without push there is no
   * event when somebody opens a message, so the only way to notice is to ask
   * the provider for the read ones and compare against what we have decided.
   */
  isRead?: boolean;
  /**
   * Only mail still in the inbox. Each adapter knows its own name for that
   * folder — Gmail's INBOX label, Graph's well-known "inbox" — so callers
   * do not have to carry provider-specific ids to ask a simple question.
   */
  inboxOnly?: boolean;
  /**
   * Graph returns full metadata in a list response for free; Gmail does not.
   * Callers ask, adapters honour it when they can.
   */
  includeMetadata?: boolean;
  /** Opt in to the provider's preview string. See MessageMetadata.bodyPreview. */
  includeBodyPreview?: boolean;
}

export interface MetadataOptions {
  /** Opt in to the provider's preview string. See MessageMetadata.bodyPreview. */
  includeBodyPreview?: boolean;
}

export interface ListMessagesResult {
  messages: MessageRef[];
  nextPageToken: string | null;
  /** Best-effort; providers only ever approximate this. */
  estimatedTotal: number | null;
}

export type FolderKindHint = "system" | "user";

export interface ProviderFolder {
  id: string;
  name: string;
  /** Full path with "/" separators, e.g. "Clients/Acme". */
  path: string;
  parentId: string | null;
  kind: FolderKindHint;
  messageCount: number | null;
}

export interface MoveOrLabelParams {
  messageId: string;
  /** Provider folder id to file the message under. */
  destinationFolderId: string;
  /**
   * Gmail: also drop INBOX, so "sorted" means out of the inbox rather than
   * merely tagged. Outlook ignores it — a move already leaves the inbox.
   */
  removeFromInbox?: boolean;
  /** Provider folder ids to strip. Gmail only; Outlook has one parent. */
  removeFolderIds?: string[];
}

export interface MoveResult {
  messageId: string;
  /**
   * Outlook mints a new id when a message changes folder. Gmail keeps the
   * same id. Callers must persist this so idempotency keys stay accurate.
   */
  newMessageId: string;
  destinationFolderId: string;
  removedFolderIds: string[];
  /** Enough state to reverse this exact move. */
  undo: {
    /** The id to act on when undoing — the post-move id. */
    messageId: string;
    restoreFolderIds: string[];
    /** Outlook: the folder to move it back to. */
    restoreParentFolderId: string | null;
  };
}

export interface RestoreParams {
  messageId: string;
  /** Provider folder ids the message had before we touched it. */
  addFolderIds: string[];
  /** Provider folder ids we applied and should now take away. */
  removeFolderIds: string[];
}

export interface RestoreResult {
  messageId: string;
  /** Outlook mints a new id on every move, undo included. */
  newMessageId: string;
}

export interface SubscribeParams {
  /** Where the provider should POST notifications. */
  notificationUrl: string;
  /** Echoed back by the provider so we can authenticate the callback. */
  clientState: string;
  /** Gmail only: the Pub/Sub topic that receives push messages. */
  topicName?: string;
}

export interface SubscriptionInfo {
  subscriptionId: string | null;
  resource: string | null;
  clientState: string | null;
  expiresAt: Date | null;
  /** Opaque starting point for the first deltaSync after subscribing. */
  cursor: DeltaCursor;
}

/**
 * Opaque to callers. Gmail tracks a single history id; Graph needs one delta
 * link per folder. Persisted as jsonb so neither shape leaks upward.
 */
export type DeltaCursor =
  | { kind: "gmail"; historyId: string | null }
  | { kind: "outlook"; links: Record<string, string> }
  | ImapCursor
  | { kind: "none" };

/**
 * IMAP has no change feed, so the cursor is what the poller last saw of the
 * inbox. UIDs only mean anything alongside the UIDVALIDITY they were issued
 * under; when that changes every stored UID is void and the inbox is resynced.
 */
export interface ImapCursor {
  kind: "imap";
  /** Null until the first poll establishes a baseline. */
  inbox: {
    /** A bigint on the wire, kept as a string so JSON cannot round it. */
    uidValidity: string;
    /** Highest UID already reported. Only UIDs above it are new. */
    lastUid: number;
    /**
     * Unread UIDs inside the catch-up window at the last poll. One of these
     * turning read is how "sort after reading" notices an opened message.
     */
    unseen: number[];
  } | null;
  /** When the last successful poll started, for bounding a resync. */
  polledAt: string | null;
}

export type ChangeType = "created" | "moved" | "deleted";

export interface DeltaChange {
  messageId: string;
  threadId: string | null;
  changeType: ChangeType;
  folderIds: string[];
  metadata?: MessageMetadata;
}

export interface DeltaResult {
  changes: DeltaChange[];
  cursor: DeltaCursor;
  /**
   * The cursor was too old and the provider refused it. Callers must fall
   * back to a bounded re-list rather than assume nothing changed.
   */
  expired: boolean;
}

export interface MailboxProfile {
  email: string;
  displayName: string | null;
  totalMessages: number | null;
}

export interface MailAdapter {
  readonly provider: MailProvider;
  readonly mailboxId: string;

  getProfile(): Promise<MailboxProfile>;

  listMessages(options?: ListMessagesOptions): Promise<ListMessagesResult>;
  getMessageMetadata(
    messageIds: string[],
    options?: MetadataOptions,
  ): Promise<MessageMetadata[]>;

  listFolders(): Promise<ProviderFolder[]>;
  /** Creates missing ancestors too, and is safe to call for an existing path. */
  createFolder(path: string): Promise<ProviderFolder>;

  /**
   * Renames, and re-parents when the new path has different ancestors.
   * Messages keep their place in it.
   */
  renameFolder(folderId: string, newPath: string): Promise<ProviderFolder>;

  /**
   * Removes the folder itself.
   *
   * Implementations may assume it has already been emptied. This matters:
   * deleting a Gmail label only unlabels its messages, but deleting an
   * Outlook folder moves its contents to Deleted Items. Callers must move
   * messages out first so the behaviour is the same either way — and so
   * "we never delete a message" stays true.
   */
  deleteFolder(folderId: string): Promise<void>;

  moveOrLabel(params: MoveOrLabelParams): Promise<MoveResult>;
  /**
   * Puts a message back exactly as it was. Separate from moveOrLabel because
   * an undo restores a *set* of labels, which the single-destination shape of
   * a move cannot express.
   */
  restoreMessage(params: RestoreParams): Promise<RestoreResult>;

  subscribe(params: SubscribeParams): Promise<SubscriptionInfo>;
  renewSubscription(
    subscription: SubscriptionInfo,
    params: SubscribeParams,
  ): Promise<SubscriptionInfo>;
  deltaSync(cursor: DeltaCursor): Promise<DeltaResult>;
}
