import { ProviderError } from "./errors";
import { providerFetch, providerFetchJson, type ProviderRequest } from "./http";
import { GMAIL_COST, bucketFor } from "./quota";
import {
  ancestorPaths,
  comparablePath,
  leafName,
  normalizePath,
} from "./path";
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

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const BATCH_ENDPOINT = "https://gmail.googleapis.com/batch/gmail/v1";

/** Gmail's own labels. We never create, rename or file into these. */
const SYSTEM_LABELS = new Set([
  "INBOX", "SENT", "DRAFT", "SPAM", "TRASH", "UNREAD", "STARRED", "IMPORTANT",
  "CHAT", "CATEGORY_PERSONAL", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS",
  "CATEGORY_UPDATES", "CATEGORY_FORUMS",
]);

/**
 * Gmail caps a batch at 100 sub-requests, but the real constraint is quota:
 * each messages.get costs 5 units against 250 per second, so fifty would
 * spend the whole second in one call. Twenty-five leaves room for the
 * listing and for live sorting running alongside a backfill.
 */
const BATCH_SIZE = 25;

const METADATA_HEADERS = ["From", "To", "Subject", "Date", "List-Id", "List-Unsubscribe"];

/** Matches what the classifier is allowed to see. */
const PREVIEW_LIMIT = 500;

export interface GmailAdapterDeps {
  mailboxId: string;
  getAccessToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  retry?: ProviderRequest["retry"];
}

export class GmailAdapter implements MailAdapter {
  readonly provider = "gmail" as const;
  readonly mailboxId: string;

  private folderCache: ProviderFolder[] | null = null;

  constructor(private readonly deps: GmailAdapterDeps) {
    this.mailboxId = deps.mailboxId;
  }

  // --- profile -------------------------------------------------------------

  async getProfile(): Promise<MailboxProfile> {
    const data = await this.json<{
      emailAddress: string;
      messagesTotal: number;
    }>(`${API}/profile`, { cost: GMAIL_COST.profile });
    return {
      email: data.emailAddress,
      displayName: null,
      totalMessages: data.messagesTotal ?? null,
    };
  }

  // --- listing -------------------------------------------------------------

  async listMessages(
    options: ListMessagesOptions = {},
  ): Promise<ListMessagesResult> {
    const url = new URL(`${API}/messages`);
    url.searchParams.set("maxResults", String(options.pageSize ?? 100));
    if (options.pageToken) url.searchParams.set("pageToken", options.pageToken);
    if (options.folderId) url.searchParams.append("labelIds", options.folderId);
    if (options.inboxOnly && options.folderId !== "INBOX") {
      url.searchParams.append("labelIds", "INBOX");
    }

    const query = buildSearchQuery(options);
    if (query) url.searchParams.set("q", query);

    const data = await this.json<{
      messages?: Array<{ id: string; threadId: string }>;
      nextPageToken?: string;
      resultSizeEstimate?: number;
    }>(url.toString());

    return {
      // Gmail returns newest first, which is the order the backfill wants.
      messages: (data.messages ?? []).map((m) => ({
        id: m.id,
        threadId: m.threadId,
      })),
      nextPageToken: data.nextPageToken ?? null,
      estimatedTotal: data.resultSizeEstimate ?? null,
    };
  }

  /**
   * format=metadata is the whole privacy story: Gmail returns headers and
   * label ids and no body at all, so there is nothing to accidentally store.
   */
  async getMessageMetadata(
    messageIds: string[],
    options: MetadataOptions = {},
  ): Promise<MessageMetadata[]> {
    if (messageIds.length === 0) return [];

    const folders = await this.listFolders();
    const pathById = new Map(folders.map((f) => [f.id, f.path]));
    const results: MessageMetadata[] = [];

    for (let i = 0; i < messageIds.length; i += BATCH_SIZE) {
      const chunk = messageIds.slice(i, i + BATCH_SIZE);
      const raw = await this.batchGetMessages(chunk);
      for (const message of raw) {
        results.push(toMetadata(message, pathById, options));
      }
    }
    return results;
  }

  /**
   * One HTTP round trip for up to fifty messages. Fetching a 500-message
   * onboarding scan one at a time would be 500 requests; this makes it ten.
   */
  private async batchGetMessages(ids: string[]): Promise<GmailMessage[]> {
    const boundary = `mailsort-${crypto.randomUUID()}`;
    const headerParams = METADATA_HEADERS.map(
      (h) => `metadataHeaders=${encodeURIComponent(h)}`,
    ).join("&");

    const body =
      ids
        .map(
          (id, index) =>
            `--${boundary}\r\n` +
            `Content-Type: application/http\r\n` +
            `Content-ID: <item-${index}>\r\n\r\n` +
            `GET /gmail/v1/users/me/messages/${encodeURIComponent(id)}` +
            `?format=metadata&${headerParams}\r\n\r\n`,
        )
        .join("") + `--${boundary}--\r\n`;

    await this.spend(GMAIL_COST.messagesGet * ids.length);

    const response = await providerFetch({
      url: BATCH_ENDPOINT,
      method: "POST",
      headers: { "Content-Type": `multipart/mixed; boundary=${boundary}` },
      body,
      authorization: this.deps.getAccessToken,
      mailboxId: this.mailboxId,
      fetchImpl: this.deps.fetchImpl,
      concurrency: this.deps.concurrency,
      retry: this.deps.retry,
    });

    return parseBatchResponse(response.text, response.headers);
  }

  // --- folders -------------------------------------------------------------

  async listFolders(): Promise<ProviderFolder[]> {
    if (this.folderCache) return this.folderCache;

    const data = await this.json<{ labels?: GmailLabel[] }>(`${API}/labels`, {
      cost: GMAIL_COST.labelsList,
    });
    const labels = data.labels ?? [];
    const byPath = new Map(
      labels.map((l) => [comparablePath(l.name), l] as const),
    );

    this.folderCache = labels.map((label) => {
      const isSystem = label.type === "system" || SYSTEM_LABELS.has(label.id);
      const parent = parentOf(label.name, byPath);
      return {
        id: label.id,
        name: isSystem ? label.name : leafName(label.name),
        path: isSystem ? label.name : normalizePath(label.name),
        parentId: parent?.id ?? null,
        kind: isSystem ? ("system" as const) : ("user" as const),
        messageCount: label.messagesTotal ?? null,
      };
    });
    return this.folderCache;
  }

  /**
   * Gmail expresses nesting as a slash inside the label name, but a child
   * only displays correctly when its ancestors exist as labels too, so create
   * the whole chain.
   */
  async createFolder(path: string): Promise<ProviderFolder> {
    const normalized = normalizePath(path);
    if (!normalized) {
      throw new ProviderError("invalid_request", "Folder path cannot be empty");
    }

    let created: ProviderFolder | null = null;

    for (const ancestor of ancestorPaths(normalized)) {
      const existing = await this.findFolderByPath(ancestor);
      if (existing) {
        created = existing;
        continue;
      }
      created = await this.createSingleLabel(ancestor);
    }

    if (!created) {
      throw new ProviderError("unknown", `Could not create folder ${path}`);
    }
    return created;
  }

  private async createSingleLabel(path: string): Promise<ProviderFolder> {
    try {
      const label = await this.json<GmailLabel>(`${API}/labels`, {
        method: "POST",
        cost: GMAIL_COST.labelsCreate,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: path,
          labelListVisibility: "labelShow",
          messageListVisibility: "show",
        }),
      });
      this.folderCache = null;
      return {
        id: label.id,
        name: leafName(label.name),
        path: normalizePath(label.name),
        parentId: null,
        kind: "user",
        messageCount: null,
      };
    } catch (error) {
      // Another worker won the race. Re-read rather than fail the job.
      if (error instanceof ProviderError && error.code === "conflict") {
        this.folderCache = null;
        const existing = await this.findFolderByPath(path);
        if (existing) return existing;
      }
      throw error;
    }
  }

  /** A Gmail label's name *is* its path, so re-parenting is just a rename. */
  async renameFolder(folderId: string, newPath: string): Promise<ProviderFolder> {
    const normalized = normalizePath(newPath);
    if (!normalized) {
      throw new ProviderError("invalid_request", "Folder path cannot be empty");
    }

    // The new parent has to exist as a label or the child displays oddly.
    for (const ancestor of ancestorPaths(normalized).slice(0, -1)) {
      if (!(await this.findFolderByPath(ancestor))) {
        await this.createSingleLabel(ancestor);
      }
    }

    const label = await this.json<GmailLabel>(
      `${API}/labels/${encodeURIComponent(folderId)}`,
      {
        method: "PATCH",
        cost: GMAIL_COST.labelsCreate,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: normalized }),
      },
    );

    this.folderCache = null;
    return {
      id: label.id,
      name: leafName(label.name),
      path: normalizePath(label.name),
      parentId: null,
      kind: "user",
      messageCount: null,
    };
  }

  /**
   * Deleting a label unlabels its messages; it never deletes mail. Callers
   * still move messages out first, so behaviour matches Outlook.
   */
  async deleteFolder(folderId: string): Promise<void> {
    if (SYSTEM_LABELS.has(folderId)) {
      throw new ProviderError(
        "invalid_request",
        "Gmail's own labels cannot be removed",
      );
    }
    await this.json(`${API}/labels/${encodeURIComponent(folderId)}`, {
      method: "DELETE",
      cost: GMAIL_COST.labelsCreate,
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
   * Gmail has no move: filing a message means adding a label and, when the
   * user wants a genuinely sorted inbox, removing INBOX. Nothing is deleted,
   * and the undo payload is enough to put every label back exactly as it was.
   */
  async moveOrLabel(params: MoveOrLabelParams): Promise<MoveResult> {
    const removeFolderIds = [...(params.removeFolderIds ?? [])];
    if (params.removeFromInbox !== false && !removeFolderIds.includes("INBOX")) {
      removeFolderIds.push("INBOX");
    }

    const updated = await this.json<GmailMessage>(
      `${API}/messages/${encodeURIComponent(params.messageId)}/modify`,
      {
        method: "POST",
        cost: GMAIL_COST.messagesModify,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          addLabelIds: [params.destinationFolderId],
          removeLabelIds: removeFolderIds,
        }),
      },
    );

    return {
      messageId: params.messageId,
      // Labelling never changes a Gmail message id.
      newMessageId: updated.id ?? params.messageId,
      destinationFolderId: params.destinationFolderId,
      removedFolderIds: removeFolderIds,
      undo: {
        messageId: params.messageId,
        restoreFolderIds: removeFolderIds,
        restoreParentFolderId: null,
      },
    };
  }

  /** The exact inverse of the modify call that filed it. */
  async restoreMessage(params: RestoreParams): Promise<RestoreResult> {
    const updated = await this.json<GmailMessage>(
      `${API}/messages/${encodeURIComponent(params.messageId)}/modify`,
      {
        method: "POST",
        cost: GMAIL_COST.messagesModify,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          addLabelIds: params.addFolderIds,
          removeLabelIds: params.removeFolderIds,
        }),
      },
    );
    return {
      messageId: params.messageId,
      newMessageId: updated.id ?? params.messageId,
    };
  }

  // --- push + delta --------------------------------------------------------

  async subscribe(params: SubscribeParams): Promise<SubscriptionInfo> {
    if (!params.topicName) {
      throw new ProviderError(
        "invalid_request",
        "Gmail push requires a Pub/Sub topic name",
      );
    }

    const data = await this.json<{ historyId: string; expiration: string }>(
      `${API}/watch`,
      {
        method: "POST",
        cost: GMAIL_COST.watch,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topicName: params.topicName,
          labelIds: ["INBOX"],
          labelFilterBehavior: "include",
        }),
      },
    );

    return {
      // Gmail has no subscription id; the topic registration is the identity.
      subscriptionId: null,
      resource: params.topicName,
      clientState: params.clientState,
      expiresAt: data.expiration ? new Date(Number(data.expiration)) : null,
      cursor: { kind: "gmail", historyId: data.historyId ?? null },
    };
  }

  /** watch is idempotent and re-issues the expiry, so renewal is a re-watch. */
  async renewSubscription(
    _subscription: SubscriptionInfo,
    params: SubscribeParams,
  ): Promise<SubscriptionInfo> {
    return this.subscribe(params);
  }

  async stopSubscription(): Promise<void> {
    await this.json(`${API}/stop`, { method: "POST" });
  }

  async deltaSync(cursor: DeltaCursor): Promise<DeltaResult> {
    if (cursor.kind !== "gmail" || !cursor.historyId) {
      return { changes: [], cursor, expired: true };
    }

    const changes = new Map<string, DeltaChange>();
    let historyId = cursor.historyId;
    let pageToken: string | null = null;

    do {
      const url = new URL(`${API}/history`);
      url.searchParams.set("startHistoryId", cursor.historyId);
      url.searchParams.set("maxResults", "500");
      for (const type of ["messageAdded", "labelAdded", "labelRemoved"]) {
        url.searchParams.append("historyTypes", type);
      }
      if (pageToken) url.searchParams.set("pageToken", pageToken);

      let page: GmailHistoryPage;
      try {
        page = await this.json<GmailHistoryPage>(url.toString(), {
          cost: GMAIL_COST.history,
        });
      } catch (error) {
        // A history id older than roughly a week is simply gone. Say so
        // plainly rather than pretending nothing changed.
        if (
          error instanceof ProviderError &&
          (error.code === "cursor_expired" || error.code === "not_found")
        ) {
          return { changes: [], cursor, expired: true };
        }
        throw error;
      }

      for (const record of page.history ?? []) {
        collectHistoryRecord(record, changes);
      }
      if (page.historyId) historyId = page.historyId;
      pageToken = page.nextPageToken ?? null;
    } while (pageToken);

    return {
      changes: [...changes.values()],
      cursor: { kind: "gmail", historyId },
      expired: false,
    };
  }

  // --- plumbing ------------------------------------------------------------

  /**
   * Paces against the per-user quota before the request goes out. Cheaper
   * than discovering the limit from a 403 and waiting out a whole minute.
   */
  private spend(units: number): Promise<void> {
    return bucketFor(this.mailboxId).take(units);
  }

  private async json<T>(
    url: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      cost?: number;
    } = {},
  ): Promise<T> {
    await this.spend(init.cost ?? GMAIL_COST.messagesList);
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

interface GmailLabel {
  id: string;
  name: string;
  type?: string;
  messagesTotal?: number;
}

interface GmailMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  internalDate?: string;
  /**
   * Gmail returns this alongside format=metadata whether we want it or not.
   * We drop it unless a caller explicitly asks for a preview.
   */
  snippet?: string;
  payload?: {
    headers?: Array<{ name: string; value: string }>;
  };
}

interface GmailHistoryRecord {
  id?: string;
  messagesAdded?: Array<{ message: GmailMessage }>;
  labelsAdded?: Array<{ message: GmailMessage; labelIds: string[] }>;
  labelsRemoved?: Array<{ message: GmailMessage; labelIds: string[] }>;
}

interface GmailHistoryPage {
  history?: GmailHistoryRecord[];
  historyId?: string;
  nextPageToken?: string;
}


function collectHistoryRecord(
  record: GmailHistoryRecord,
  into: Map<string, DeltaChange>,
) {
  for (const added of record.messagesAdded ?? []) {
    into.set(added.message.id, {
      messageId: added.message.id,
      threadId: added.message.threadId ?? null,
      changeType: "created",
      folderIds: added.message.labelIds ?? [],
    });
  }
  // A label change is how Gmail reports "the user moved this", which is
  // exactly the signal the learning loop needs.
  for (const event of [...(record.labelsAdded ?? []), ...(record.labelsRemoved ?? [])]) {
    const existing = into.get(event.message.id);
    if (existing?.changeType === "created") continue;
    into.set(event.message.id, {
      messageId: event.message.id,
      threadId: event.message.threadId ?? null,
      changeType: "moved",
      folderIds: event.message.labelIds ?? [],
    });
  }
}

/**
 * Gmail's search syntax takes epoch seconds, which avoids the timezone
 * ambiguity of after:YYYY/MM/DD. Spam and trash are excluded by default and
 * we never want them.
 */
export function buildSearchQuery(options: ListMessagesOptions): string {
  const clauses: string[] = [];
  if (options.since) {
    clauses.push(`after:${Math.floor(options.since.getTime() / 1000)}`);
  }
  if (options.until) {
    clauses.push(`before:${Math.ceil(options.until.getTime() / 1000)}`);
  }
  if (options.isRead !== undefined) {
    clauses.push(options.isRead ? "is:read" : "is:unread");
  }
  // Chats are not mail and must never be filed.
  clauses.push("-in:chats");
  return clauses.join(" ");
}

function parentOf(
  name: string,
  byPath: Map<string, GmailLabel>,
): GmailLabel | null {
  const segments = normalizePath(name).split("/");
  if (segments.length <= 1) return null;
  return byPath.get(comparablePath(segments.slice(0, -1).join("/"))) ?? null;
}

export function toMetadata(
  message: GmailMessage,
  pathById: Map<string, string>,
  options: MetadataOptions = {},
): MessageMetadata {
  const headers = new Map(
    (message.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]),
  );
  const from = parseAddress(headers.get("from") ?? "");
  const labelIds = message.labelIds ?? [];

  return {
    id: message.id,
    threadId: message.threadId ?? null,
    from,
    to: parseAddressList(headers.get("to") ?? ""),
    subject: headers.get("subject") ?? null,
    receivedAt: message.internalDate
      ? new Date(Number(message.internalDate))
      : new Date(0),
    folderIds: labelIds,
    folderPaths: labelIds
      .map((id) => pathById.get(id))
      .filter((p): p is string => !!p),
    listId: headers.get("list-id") ?? headers.get("list-unsubscribe") ?? null,
    hasAttachments: false,
    isUnread: labelIds.includes("UNREAD"),
    // Deliberately omitted unless asked for: an absent key is harder to
    // persist by accident than an empty string.
    ...(options.includeBodyPreview && message.snippet
      ? { bodyPreview: message.snippet.slice(0, PREVIEW_LIMIT) }
      : {}),
  };
}

/** `"Nike Team" <news@nike.com>` and bare addresses both appear in the wild. */
export function parseAddress(raw: string): { email: string; name: string | null } {
  const angled = raw.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (angled) {
    const name = angled[1]!.replace(/^["']|["']$/g, "").trim();
    return { email: angled[2]!.trim().toLowerCase(), name: name || null };
  }
  return { email: raw.trim().toLowerCase(), name: null };
}

export function parseAddressList(raw: string): string[] {
  if (!raw) return [];
  return splitAddressList(raw)
    .map((part) => parseAddress(part).email)
    .filter(Boolean);
}

/** Commas inside a quoted display name must not split the list. */
function splitAddressList(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let inAngles = false;

  for (const char of raw) {
    if (char === '"') inQuotes = !inQuotes;
    else if (char === "<") inAngles = true;
    else if (char === ">") inAngles = false;

    if (char === "," && !inQuotes && !inAngles) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/**
 * Gmail's batch endpoint answers with multipart/mixed, each part an embedded
 * HTTP response. Sub-requests fail independently, so a single missing message
 * must not sink the whole chunk.
 */
export function parseBatchResponse(
  body: string,
  headers: Headers,
): GmailMessage[] {
  const boundary = extractBoundary(headers.get("content-type"));
  if (!boundary) {
    throw new ProviderError(
      "unknown",
      "Gmail batch response had no multipart boundary",
    );
  }

  const messages: GmailMessage[] = [];

  for (const part of body.split(`--${boundary}`)) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === "--") continue;

    const statusMatch = trimmed.match(/HTTP\/[\d.]+\s+(\d{3})/);
    if (!statusMatch) continue;
    const status = Number(statusMatch[1]);

    const jsonStart = trimmed.indexOf("{");
    if (jsonStart === -1) continue;
    const jsonEnd = trimmed.lastIndexOf("}");
    if (jsonEnd <= jsonStart) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1));
    } catch {
      continue;
    }

    // A 404 for one message (deleted mid-scan) is normal. Skip it.
    if (status < 200 || status >= 300) continue;
    const message = parsed as GmailMessage;
    if (message?.id) messages.push(message);
  }

  return messages;
}

function extractBoundary(contentType: string | null): string | null {
  if (!contentType) return null;
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  return (match?.[1] ?? match?.[2])?.trim() ?? null;
}
