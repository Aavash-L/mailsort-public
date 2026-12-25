import { ProviderError } from "./errors";
import { providerFetchJson, type ProviderRequest } from "./http";
import { comparablePath, leafName, normalizePath, splitPath } from "./path";
import type {
  DeltaChange,
  DeltaCursor,
  MetadataOptions,
  DeltaResult,
  ListMessagesOptions,
  ListMessagesResult,
  MailAdapter,
  MailboxProfile,
  MessageMetadata,
  MoveOrLabelParams,
  MoveResult,
  ProviderFolder,
  RestoreParams,
  RestoreResult,
  SubscribeParams,
  SubscriptionInfo,
} from "./types";

const GRAPH = "https://graph.microsoft.com/v1.0";

/** Everything the classifier needs, and no body property anywhere. */
const MESSAGE_SELECT = [
  "id",
  "conversationId",
  "subject",
  "from",
  "toRecipients",
  "receivedDateTime",
  "parentFolderId",
  "hasAttachments",
  "isRead",
].join(",");

/** Graph rejects a $batch with more than twenty sub-requests. */
const BATCH_SIZE = 20;

/** Matches what the classifier is allowed to see. */
const PREVIEW_LIMIT = 500;

/** Only added when a caller explicitly opts in. */
const PREVIEW_SELECT = `${MESSAGE_SELECT},bodyPreview`;

/** Message subscriptions max out just under three days. Renew well inside it. */
const MAX_SUBSCRIPTION_MINUTES = 4230;

const WELL_KNOWN_FOLDERS = new Set([
  "inbox", "drafts", "sentitems", "deleteditems", "junkemail", "outbox",
  "archive", "conversationhistory", "clutter", "recoverableitemsdeletions",
  "scheduled", "searchfolders", "syncissues", "serverfailures",
  "localfailures", "conflicts",
]);

export interface OutlookAdapterDeps {
  mailboxId: string;
  getAccessToken: () => Promise<string>;
  /** Shared mailboxes address /users/{upn} instead of /me. */
  userPrincipalName?: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  retry?: ProviderRequest["retry"];
}

export class OutlookAdapter implements MailAdapter {
  readonly provider = "outlook" as const;
  readonly mailboxId: string;

  private folderCache: ProviderFolder[] | null = null;

  constructor(private readonly deps: OutlookAdapterDeps) {
    this.mailboxId = deps.mailboxId;
  }

  /** Shared mailboxes are the same API under a different root. */
  private get root(): string {
    return this.deps.userPrincipalName
      ? `${GRAPH}/users/${encodeURIComponent(this.deps.userPrincipalName)}`
      : `${GRAPH}/me`;
  }

  // --- profile -------------------------------------------------------------

  async getProfile(): Promise<MailboxProfile> {
    const data = await this.json<{
      mail: string | null;
      userPrincipalName: string;
      displayName: string | null;
    }>(`${this.root}?$select=mail,userPrincipalName,displayName`);

    return {
      email: (data.mail ?? data.userPrincipalName).toLowerCase(),
      displayName: data.displayName,
      totalMessages: null,
    };
  }

  // --- listing -------------------------------------------------------------

  /**
   * Graph hands back full metadata in a list response for the price of a
   * $select, so a scan needs no follow-up per-message fetches at all.
   */
  async listMessages(
    options: ListMessagesOptions = {},
  ): Promise<ListMessagesResult> {
    // A nextLink already encodes filter, order and page size; re-adding them
    // makes Graph reject the request.
    const url = options.pageToken
      ? options.pageToken
      : this.buildListUrl(options);

    const data = await this.json<{
      value?: GraphMessage[];
      "@odata.nextLink"?: string;
      "@odata.count"?: number;
    }>(url);

    const pathById = options.includeMetadata
      ? new Map((await this.listFolders()).map((f) => [f.id, f.path]))
      : new Map<string, string>();

    return {
      messages: (data.value ?? []).map((message) => ({
        id: message.id,
        threadId: message.conversationId ?? null,
        metadata: options.includeMetadata
          ? toMetadata(message, pathById, {
              includeBodyPreview: options.includeBodyPreview,
            })
          : undefined,
      })),
      nextPageToken: data["@odata.nextLink"] ?? null,
      estimatedTotal: data["@odata.count"] ?? null,
    };
  }

  private buildListUrl(options: ListMessagesOptions): string {
    const folder = options.folderId ?? (options.inboxOnly ? "inbox" : null);
    const base = folder
      ? `${this.root}/mailFolders/${encodeURIComponent(folder)}/messages`
      : `${this.root}/messages`;

    const url = new URL(base);
    url.searchParams.set(
      "$select",
      options.includeBodyPreview ? PREVIEW_SELECT : MESSAGE_SELECT,
    );
    url.searchParams.set("$top", String(options.pageSize ?? 50));
    // Newest first: the backfill sorts the mail the user cares about soonest.
    url.searchParams.set("$orderby", "receivedDateTime desc");

    const filters: string[] = [];
    if (options.since) {
      filters.push(`receivedDateTime ge ${options.since.toISOString()}`);
    }
    if (options.until) {
      filters.push(`receivedDateTime lt ${options.until.toISOString()}`);
    }
    if (options.isRead !== undefined) {
      filters.push(`isRead eq ${options.isRead ? "true" : "false"}`);
    }
    if (filters.length) url.searchParams.set("$filter", filters.join(" and "));

    return url.toString();
  }

  async getMessageMetadata(
    messageIds: string[],
    options: MetadataOptions = {},
  ): Promise<MessageMetadata[]> {
    if (messageIds.length === 0) return [];

    const pathById = new Map((await this.listFolders()).map((f) => [f.id, f.path]));
    const select = options.includeBodyPreview ? PREVIEW_SELECT : MESSAGE_SELECT;
    const results: MessageMetadata[] = [];

    for (let i = 0; i < messageIds.length; i += BATCH_SIZE) {
      const chunk = messageIds.slice(i, i + BATCH_SIZE);
      const response = await this.json<{ responses?: GraphBatchResponse[] }>(
        `${GRAPH}/$batch`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requests: chunk.map((id, index) => ({
              id: String(index),
              method: "GET",
              url: `/me/messages/${id}?$select=${select}`,
            })),
          }),
        },
      );

      for (const item of response.responses ?? []) {
        // Sub-requests fail independently; a message deleted mid-scan is
        // normal and must not sink the batch.
        if (item.status < 200 || item.status >= 300) continue;
        if (!item.body?.id) continue;
        results.push(toMetadata(item.body, pathById, options));
      }
    }
    return results;
  }

  // --- folders -------------------------------------------------------------

  /** Graph returns one level at a time, so walk the tree breadth-first. */
  async listFolders(): Promise<ProviderFolder[]> {
    if (this.folderCache) return this.folderCache;

    const collected: ProviderFolder[] = [];
    const queue: Array<{ id: string | null; prefix: string }> = [
      { id: null, prefix: "" },
    ];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const base = current.id
        ? `${this.root}/mailFolders/${encodeURIComponent(current.id)}/childFolders`
        : `${this.root}/mailFolders`;

      let next: string | null = `${base}?$top=100`;
      while (next) {
        const page: GraphFolderPage = await this.json<GraphFolderPage>(next);
        for (const folder of page.value ?? []) {
          const path = current.prefix
            ? `${current.prefix}/${folder.displayName}`
            : folder.displayName;
          const normalized = normalizePath(path);

          collected.push({
            id: folder.id,
            name: leafName(normalized),
            path: normalized,
            parentId: current.id,
            kind: isWellKnown(folder.displayName) && !current.id
              ? "system"
              : "user",
            messageCount: folder.totalItemCount ?? null,
          });

          if ((folder.childFolderCount ?? 0) > 0) {
            queue.push({ id: folder.id, prefix: normalized });
          }
        }
        next = page["@odata.nextLink"] ?? null;
      }
    }

    this.folderCache = collected;
    return collected;
  }

  async createFolder(path: string): Promise<ProviderFolder> {
    const segments = splitPath(normalizePath(path));
    if (segments.length === 0) {
      throw new ProviderError("invalid_request", "Folder path cannot be empty");
    }

    let parentId: string | null = null;
    let currentPath = "";
    let created: ProviderFolder | null = null;

    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;

      const existing = await this.findFolderByPath(currentPath);
      if (existing) {
        parentId = existing.id;
        created = existing;
        continue;
      }

      created = await this.createSingleFolder(segment, parentId, currentPath);
      parentId = created.id;
    }

    if (!created) {
      throw new ProviderError("unknown", `Could not create folder ${path}`);
    }
    return created;
  }

  private async createSingleFolder(
    displayName: string,
    parentId: string | null,
    fullPath: string,
  ): Promise<ProviderFolder> {
    const url = parentId
      ? `${this.root}/mailFolders/${encodeURIComponent(parentId)}/childFolders`
      : `${this.root}/mailFolders`;

    try {
      const folder = await this.json<GraphFolder>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName }),
      });
      this.folderCache = null;
      return {
        id: folder.id,
        name: displayName,
        path: normalizePath(fullPath),
        parentId,
        kind: "user",
        messageCount: null,
      };
    } catch (error) {
      // Graph answers a duplicate displayName with 409. Adopt the winner.
      if (error instanceof ProviderError && error.code === "conflict") {
        this.folderCache = null;
        const existing = await this.findFolderByPath(fullPath);
        if (existing) return existing;
      }
      throw error;
    }
  }

  /**
   * Graph keeps the name and the parent apart, so re-parenting is a move and
   * renaming is a patch. Both may be needed.
   */
  async renameFolder(folderId: string, newPath: string): Promise<ProviderFolder> {
    const segments = splitPath(normalizePath(newPath));
    if (segments.length === 0) {
      throw new ProviderError("invalid_request", "Folder path cannot be empty");
    }

    const name = segments[segments.length - 1]!;
    const parentPath = segments.slice(0, -1).join("/");

    let parentId: string | null = null;
    if (parentPath) {
      const parent =
        (await this.findFolderByPath(parentPath)) ??
        (await this.createFolder(parentPath));
      parentId = parent.id;
    }

    const current = await this.json<GraphFolder & { parentFolderId?: string }>(
      `${this.root}/mailFolders/${encodeURIComponent(folderId)}`,
    );

    let id = folderId;
    // Moving mints a new id, so it has to happen before the rename.
    if (parentId && current.parentFolderId !== parentId) {
      const moved = await this.json<GraphFolder>(
        `${this.root}/mailFolders/${encodeURIComponent(folderId)}/move`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ destinationId: parentId }),
        },
      );
      id = moved.id;
    }

    const renamed = await this.json<GraphFolder>(
      `${this.root}/mailFolders/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: name }),
      },
    );

    this.folderCache = null;
    return {
      id: renamed.id,
      name,
      path: normalizePath(newPath),
      parentId,
      kind: "user",
      messageCount: null,
    };
  }

  /**
   * Graph moves a deleted folder and everything in it to Deleted Items, so
   * this refuses a folder that still has mail. Emptying first is the caller's
   * job, and is what keeps "we never delete a message" true on Outlook.
   */
  async deleteFolder(folderId: string): Promise<void> {
    const folder = await this.json<GraphFolder>(
      `${this.root}/mailFolders/${encodeURIComponent(folderId)}`,
    );

    if ((folder.totalItemCount ?? 0) > 0) {
      throw new ProviderError(
        "conflict",
        `"${folder.displayName}" still has mail in it. Move it somewhere else first.`,
      );
    }

    await this.json(`${this.root}/mailFolders/${encodeURIComponent(folderId)}`, {
      method: "DELETE",
    });
    this.folderCache = null;
  }

  private async findFolderByPath(path: string): Promise<ProviderFolder | null> {
    const folders = await this.listFolders();
    const target = comparablePath(path);
    return folders.find((f) => comparablePath(f.path) === target) ?? null;
  }

  // --- moving --------------------------------------------------------------

  /**
   * A real move between folders. Graph returns a *new* message id, because the
   * message is recreated in the destination — the caller has to keep it or the
   * next delta pass will treat the same mail as unseen.
   */
  async moveOrLabel(params: MoveOrLabelParams): Promise<MoveResult> {
    const original = await this.json<GraphMessage>(
      `${this.root}/messages/${encodeURIComponent(params.messageId)}` +
        `?$select=id,parentFolderId`,
    );

    const moved = await this.json<GraphMessage>(
      `${this.root}/messages/${encodeURIComponent(params.messageId)}/move`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinationId: params.destinationFolderId }),
      },
    );

    const previousParent = original.parentFolderId ?? null;

    return {
      messageId: params.messageId,
      newMessageId: moved.id,
      destinationFolderId: params.destinationFolderId,
      removedFolderIds: previousParent ? [previousParent] : [],
      undo: {
        messageId: moved.id,
        restoreFolderIds: previousParent ? [previousParent] : [],
        restoreParentFolderId: previousParent,
      },
    };
  }

  /** Graph has no labels, so restoring means moving it back. */
  async restoreMessage(params: RestoreParams): Promise<RestoreResult> {
    const destination = params.addFolderIds[0];
    if (!destination) {
      throw new ProviderError(
        "invalid_request",
        "Cannot restore a message without knowing where it came from",
      );
    }

    const moved = await this.json<GraphMessage>(
      `${this.root}/messages/${encodeURIComponent(params.messageId)}/move`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinationId: destination }),
      },
    );

    return { messageId: params.messageId, newMessageId: moved.id };
  }

  // --- push + delta --------------------------------------------------------

  async subscribe(params: SubscribeParams): Promise<SubscriptionInfo> {
    const expiry = maxExpiry();
    const resource = this.deps.userPrincipalName
      ? `users/${this.deps.userPrincipalName}/messages`
      : "me/messages";

    const data = await this.json<GraphSubscription>(`${GRAPH}/subscriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        changeType: "created,updated",
        notificationUrl: params.notificationUrl,
        resource,
        expirationDateTime: expiry.toISOString(),
        clientState: params.clientState,
      }),
    });

    return {
      subscriptionId: data.id,
      resource: data.resource ?? resource,
      clientState: params.clientState,
      expiresAt: data.expirationDateTime
        ? new Date(data.expirationDateTime)
        : expiry,
      cursor: { kind: "outlook", links: {} },
    };
  }

  async renewSubscription(
    subscription: SubscriptionInfo,
    params: SubscribeParams,
  ): Promise<SubscriptionInfo> {
    if (!subscription.subscriptionId) return this.subscribe(params);

    const expiry = maxExpiry();
    try {
      const data = await this.json<GraphSubscription>(
        `${GRAPH}/subscriptions/${encodeURIComponent(subscription.subscriptionId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expirationDateTime: expiry.toISOString() }),
        },
      );
      return {
        ...subscription,
        expiresAt: data.expirationDateTime
          ? new Date(data.expirationDateTime)
          : expiry,
      };
    } catch (error) {
      // Graph drops subscriptions it could not deliver to. Recreate rather
      // than leave the mailbox silently unwatched.
      if (error instanceof ProviderError && error.code === "not_found") {
        return this.subscribe(params);
      }
      throw error;
    }
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    await this.json(
      `${GRAPH}/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { method: "DELETE" },
    );
  }

  /**
   * Graph delta is per folder, so the cursor is a map. Folders the user has
   * never had tracked start from scratch, which is why the caller passes the
   * folders it cares about via the existing link set.
   */
  async deltaSync(cursor: DeltaCursor): Promise<DeltaResult> {
    if (cursor.kind !== "outlook") {
      return { changes: [], cursor: { kind: "outlook", links: {} }, expired: true };
    }

    const folders = await this.listFolders();
    const tracked = folders.filter(
      (f) => f.kind === "user" || comparablePath(f.path) === "inbox",
    );

    const links: Record<string, string> = {};
    const changes: DeltaChange[] = [];
    const pathById = new Map(folders.map((f) => [f.id, f.path]));
    let expired = false;

    for (const folder of tracked) {
      const existing = cursor.links[folder.id];
      let next: string | null =
        existing ??
        `${this.root}/mailFolders/${encodeURIComponent(folder.id)}` +
          `/messages/delta?$select=${MESSAGE_SELECT}`;

      try {
        while (next) {
          const page: GraphDeltaPage = await this.json<GraphDeltaPage>(next);

          for (const message of page.value ?? []) {
            changes.push(toDeltaChange(message, folder.id, pathById));
          }

          if (page["@odata.deltaLink"]) {
            links[folder.id] = page["@odata.deltaLink"];
            next = null;
          } else {
            next = page["@odata.nextLink"] ?? null;
          }
        }
      } catch (error) {
        if (
          error instanceof ProviderError &&
          (error.code === "cursor_expired" || error.code === "invalid_request")
        ) {
          // One stale folder token should not invalidate the rest.
          expired = true;
          continue;
        }
        throw error;
      }
    }

    return { changes, cursor: { kind: "outlook", links }, expired };
  }

  // --- plumbing ------------------------------------------------------------

  private json<T>(
    url: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ): Promise<T> {
    return providerFetchJson<T>({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body,
      authorization: this.deps.getAccessToken,
      mailboxId: this.mailboxId,
      fetchImpl: this.deps.fetchImpl,
      concurrency: this.deps.concurrency,
      retry: this.deps.retry,
    });
  }
}

// --- helpers ----------------------------------------------------------------

interface GraphRecipient {
  emailAddress?: { address?: string; name?: string };
}

interface GraphMessage {
  id: string;
  conversationId?: string;
  subject?: string | null;
  from?: GraphRecipient;
  sender?: GraphRecipient;
  toRecipients?: GraphRecipient[];
  receivedDateTime?: string;
  parentFolderId?: string;
  hasAttachments?: boolean;
  isRead?: boolean;
  /** Only requested when a caller opts in; never persisted. */
  bodyPreview?: string;
  "@removed"?: { reason?: string };
}

interface GraphFolder {
  id: string;
  displayName: string;
  childFolderCount?: number;
  totalItemCount?: number;
}

interface GraphFolderPage {
  value?: GraphFolder[];
  "@odata.nextLink"?: string;
}

interface GraphDeltaPage {
  value?: GraphMessage[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

interface GraphSubscription {
  id: string;
  resource?: string;
  expirationDateTime?: string;
}

interface GraphBatchResponse {
  id: string;
  status: number;
  body?: GraphMessage;
}

function isWellKnown(displayName: string): boolean {
  return WELL_KNOWN_FOLDERS.has(displayName.toLowerCase().replace(/\s+/g, ""));
}

/** Stay a minute inside Graph's ceiling so clock skew cannot push us over. */
export function maxExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + (MAX_SUBSCRIPTION_MINUTES - 1) * 60_000);
}

export function toMetadata(
  message: GraphMessage,
  pathById: Map<string, string>,
  options: MetadataOptions = {},
): MessageMetadata {
  const from = message.from ?? message.sender;
  const parentId = message.parentFolderId ?? null;
  const path = parentId ? pathById.get(parentId) : undefined;

  return {
    id: message.id,
    threadId: message.conversationId ?? null,
    from: {
      email: (from?.emailAddress?.address ?? "").toLowerCase(),
      name: from?.emailAddress?.name ?? null,
    },
    to: (message.toRecipients ?? [])
      .map((r) => (r.emailAddress?.address ?? "").toLowerCase())
      .filter(Boolean),
    subject: message.subject ?? null,
    receivedAt: message.receivedDateTime
      ? new Date(message.receivedDateTime)
      : new Date(0),
    folderIds: parentId ? [parentId] : [],
    folderPaths: path ? [path] : [],
    // Graph exposes list headers only via internetMessageHeaders, which costs
    // an extra round trip. The classifier gets this from the sender instead.
    listId: null,
    hasAttachments: message.hasAttachments ?? false,
    isUnread: message.isRead === false,
    // Deliberately omitted unless asked for: an absent key is harder to
    // persist by accident than an empty string.
    ...(options.includeBodyPreview && message.bodyPreview
      ? { bodyPreview: message.bodyPreview.slice(0, PREVIEW_LIMIT) }
      : {}),
  };
}

function toDeltaChange(
  message: GraphMessage,
  folderId: string,
  pathById: Map<string, string>,
): DeltaChange {
  if (message["@removed"]) {
    return {
      messageId: message.id,
      threadId: message.conversationId ?? null,
      // A removal from a tracked folder is usually a move, not a deletion:
      // Graph reports the arrival separately in the destination's delta.
      changeType: "deleted",
      folderIds: [folderId],
    };
  }

  return {
    messageId: message.id,
    threadId: message.conversationId ?? null,
    changeType: "created",
    folderIds: [message.parentFolderId ?? folderId],
    metadata: toMetadata(message, pathById),
  };
}
