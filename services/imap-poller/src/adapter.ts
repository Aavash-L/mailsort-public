import type { FetchMessageObject, ListResponse } from "imapflow";
import { ProviderError } from "@/lib/providers/errors";
import {
  comparablePath,
  leafName,
  normalizePath,
  sanitizeSegment,
  splitPath,
} from "@/lib/providers/path";
import type {
  DeltaChange,
  DeltaCursor,
  DeltaResult,
  ImapCursor,
  ListMessagesOptions,
  ListMessagesResult,
  MailAdapter,
  MailboxProfile,
  MessageMetadata,
  MetadataOptions,
  MoveOrLabelParams,
  MoveResult,
  ProviderFolder,
  RestoreParams,
  RestoreResult,
  SubscribeParams,
  SubscriptionInfo,
} from "@/lib/providers/types";
import type { ImapConnection } from "./connection";
import { decodeMessageId, encodeMessageId } from "./ids";
import {
  PREVIEW_FETCH_BYTES,
  choosePreviewPart,
  decodePreview,
  hasAttachments,
  type PreviewPart,
} from "./preview";

/**
 * A MailAdapter over plain IMAP. Yahoo is the first preset; nothing in here
 * knows it is Yahoo.
 *
 * The model is Outlook's rather than Gmail's: folders are real, a message
 * lives in exactly one, and filing it is a MOVE. A move mints a new UID in
 * the destination, so — exactly as with Graph — the id we hand back after a
 * move is not the id we were given.
 *
 * A message id is `<uidvalidity>:<uid>:<folder path>`. A UID means nothing
 * without the UIDVALIDITY it was issued under; if the server resets a folder,
 * every old id for it stops matching and is treated as gone rather than
 * risking an action on whichever new message inherited the number.
 */

export const INBOX = "INBOX";

/** How far back "unread" is tracked for sort-after-reading. */
export const UNSEEN_WINDOW_DAYS = 14;
/** Bounds the cursor's size on a mailbox with thousands of unread messages. */
export const MAX_TRACKED_UNSEEN = 2000;
/** New messages reported per poll; the rest are picked up on the next one. */
export const MAX_NEW_PER_POLL = 500;
/** A first poll reports this much recent mail so nothing falls in the gap. */
export const BASELINE_LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** Slack when resyncing after a UIDVALIDITY change. */
export const RESYNC_OVERLAP_MS = 60 * 1000;

const HEADER_FIELDS = ["list-id", "list-unsubscribe"];

/** Runs one unit of work on the account's single connection. */
export interface ImapSessionRunner {
  run<T>(label: string, work: (connection: ImapConnection) => Promise<T>): Promise<T>;
}

export interface ImapAdapterDeps {
  mailboxId: string;
  email: string;
  session: ImapSessionRunner;
  now?: () => Date;
}

export class ImapAdapter implements MailAdapter {
  readonly provider = "imap" as const;
  readonly mailboxId: string;

  constructor(private readonly deps: ImapAdapterDeps) {
    this.mailboxId = deps.mailboxId;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  // --- profile -------------------------------------------------------------

  async getProfile(): Promise<MailboxProfile> {
    return this.deps.session.run("reading the mailbox", async (connection) => {
      const status = await connection.status(INBOX, { messages: true });
      return {
        email: this.deps.email.toLowerCase(),
        displayName: null,
        totalMessages: status.messages ?? null,
      };
    });
  }

  // --- listing -------------------------------------------------------------

  /**
   * Without a folder this lists the inbox, not the whole account. Sent mail,
   * drafts and folders the person already filed into are not ours to move,
   * and IMAP has no single "all mail" view to search instead.
   *
   * SEARCH SINCE matches on the date alone, in the server's timezone, so the
   * search is widened by a day and the exact window applied to the metadata.
   */
  async listMessages(options: ListMessagesOptions = {}): Promise<ListMessagesResult> {
    const folder = options.folderId ?? INBOX;
    const pageSize = Math.max(1, Math.min(options.pageSize ?? 50, 500));
    const token = options.pageToken ? decodePageToken(options.pageToken) : null;

    const page = await this.deps.session.run("listing messages", async (connection) => {
      const opened = await openFolder(connection, folder, true);
      if (token && token.v !== opened.uidValidity) {
        throw new ProviderError(
          "cursor_expired",
          "The mail server reset this folder while it was being listed",
        );
      }
      if (token && token.b <= 1) return { uids: [] as number[], opened };

      const query: Parameters<ImapConnection["search"]>[0] = {};
      if (options.since) query.since = new Date(options.since.getTime() - 86_400_000);
      if (options.until) query.before = new Date(options.until.getTime() + 86_400_000);
      if (token) query.uid = `1:${token.b - 1}`;
      if (!options.since && !options.until && !token) query.all = true;

      const found = (await connection.search(query, { uid: true })) || [];
      // "n:*" always matches the newest message, even below n. Filter it out.
      const uids = found.filter((uid) => !token || uid < token.b).sort((a, b) => b - a);
      return { uids, opened };
    });

    const pageUids = page.uids.slice(0, pageSize);
    const last = pageUids[pageUids.length - 1];
    const nextPageToken =
      page.uids.length > pageSize && last !== undefined
        ? encodePageToken({ v: page.opened.uidValidity, b: last })
        : null;

    const ids = pageUids.map((uid) => encodeMessageId(folder, page.opened.uidValidity, uid));

    if (!options.includeMetadata) {
      return {
        messages: ids.map((id) => ({ id, threadId: null })),
        nextPageToken,
        estimatedTotal: token ? null : page.uids.length,
      };
    }

    const metadata = await this.getMessageMetadata(ids, {
      includeBodyPreview: options.includeBodyPreview,
    });
    const inWindow = metadata.filter(
      (m) =>
        (!options.since || m.receivedAt >= options.since) &&
        (!options.until || m.receivedAt < options.until),
    );
    const byId = new Map(inWindow.map((m) => [m.id, m]));

    return {
      messages: ids
        .filter((id) => byId.has(id))
        .map((id) => ({ id, threadId: null, metadata: byId.get(id) })),
      nextPageToken,
      estimatedTotal: token ? null : page.uids.length,
    };
  }

  /**
   * Headers, flags and structure — and, only when asked, the first 500
   * characters of one text part via BODY.PEEK. Never a whole message.
   *
   * A message whose folder has been reset, or which has since moved, is
   * skipped rather than failing the batch, as Graph's 404s are.
   */
  async getMessageMetadata(
    messageIds: string[],
    options: MetadataOptions = {},
  ): Promise<MessageMetadata[]> {
    if (messageIds.length === 0) return [];

    const byFolder = new Map<string, Array<{ uidValidity: string; uid: number }>>();
    for (const id of messageIds) {
      const parsed = decodeMessageId(id);
      if (!parsed) continue;
      const list = byFolder.get(parsed.folder) ?? [];
      list.push(parsed);
      byFolder.set(parsed.folder, list);
    }

    return this.deps.session.run("reading message headers", async (connection) => {
      const results: MessageMetadata[] = [];

      for (const [folder, refs] of byFolder) {
        let opened: OpenedFolder;
        try {
          opened = await openFolder(connection, folder, true);
        } catch (error) {
          if (error instanceof ProviderError && error.code === "not_found") continue;
          throw error;
        }

        const uids = refs.filter((r) => r.uidValidity === opened.uidValidity).map((r) => r.uid);
        if (uids.length === 0) continue;

        const fetched = await connection.fetchAll(
          uids.join(","),
          {
            uid: true,
            envelope: true,
            flags: true,
            internalDate: true,
            bodyStructure: true,
            headers: HEADER_FIELDS,
          },
          { uid: true },
        );

        const previews = options.includeBodyPreview
          ? await fetchPreviews(connection, fetched)
          : new Map<number, string>();

        for (const message of fetched) {
          results.push(
            toMetadata(message, folder, opened, previews.get(message.uid)),
          );
        }
      }
      return results;
    });
  }

  // --- folders -------------------------------------------------------------

  async listFolders(): Promise<ProviderFolder[]> {
    return this.deps.session.run("listing folders", async (connection) => {
      const entries = await connection.list({ statusQuery: { messages: true } });
      return entries.filter(isSelectable).map(toFolder);
    });
  }

  /** Creates missing ancestors one level at a time; Yahoo does not infer them. */
  async createFolder(path: string): Promise<ProviderFolder> {
    const segments = splitPath(normalizePath(path));
    if (segments.length === 0) {
      throw new ProviderError("invalid_request", "Folder path cannot be empty");
    }

    return this.deps.session.run("creating a folder", async (connection) => {
      const entries = await connection.list();
      const delimiter = delimiterOf(entries);
      const folders = entries.filter(isSelectable).map(toFolder);

      let parent: ProviderFolder | null = null;
      let current = "";
      for (const segment of segments) {
        current = current ? `${current}/${segment}` : segment;
        const existing = folders.find((f) => comparablePath(f.path) === comparablePath(current));
        if (existing) {
          parent = existing;
          continue;
        }

        const name = segmentFor(segment, delimiter);
        const serverPath = parent ? `${parent.id}${delimiter}${name}` : name;
        const created = await connection.mailboxCreate(serverPath);
        const folder: ProviderFolder = {
          id: created.path,
          name,
          path: normalizePath(current),
          parentId: parent?.id ?? null,
          kind: "user",
          messageCount: 0,
        };
        folders.push(folder);
        parent = folder;
      }
      return parent!;
    });
  }

  /**
   * IMAP RENAME carries the folder's children with it, so the rename the
   * caller then issues for each child finds it already done. That case — old
   * name gone, new name present — is answered with the folder as it now is.
   */
  async renameFolder(folderId: string, newPath: string): Promise<ProviderFolder> {
    const segments = splitPath(normalizePath(newPath));
    if (segments.length === 0) {
      throw new ProviderError("invalid_request", "Folder path cannot be empty");
    }

    return this.deps.session.run("renaming a folder", async (connection) => {
      const entries = await connection.list();
      const delimiter = delimiterOf(entries);
      const folders = entries.filter(isSelectable).map(toFolder);
      const current = folders.find((f) => f.id === folderId);
      const target = folders.find((f) => comparablePath(f.path) === comparablePath(newPath));

      if (!current) {
        if (target) return target;
        throw new ProviderError("not_found", "That folder no longer exists");
      }
      if (current.kind === "system") {
        throw new ProviderError("forbidden", "The mail provider's own folders can't be renamed");
      }
      if (target && target.id === current.id) return current;
      if (target) throw new ProviderError("conflict", `A folder called ${target.path} already exists`);

      const parentSegments = segments.slice(0, -1);
      let parentId: string | null = null;
      if (parentSegments.length) {
        const parentPath = parentSegments.join("/");
        const parent = folders.find((f) => comparablePath(f.path) === comparablePath(parentPath));
        if (!parent) {
          throw new ProviderError("not_found", `Create ${parentPath} before moving a folder into it`);
        }
        parentId = parent.id;
      }

      const name = segmentFor(segments[segments.length - 1]!, delimiter);
      const serverPath = parentId ? `${parentId}${delimiter}${name}` : name;
      const renamed = await connection.mailboxRename(folderId, serverPath);

      return {
        id: renamed.newPath,
        name,
        path: normalizePath(newPath),
        parentId,
        kind: "user",
        messageCount: current.messageCount,
      };
    });
  }

  /**
   * Refuses a folder that still holds mail or other folders. Callers empty it
   * first; this is the backstop that keeps "we never delete a message" true
   * on a protocol where DELETE takes the contents with it.
   */
  async deleteFolder(folderId: string): Promise<void> {
    await this.deps.session.run("removing a folder", async (connection) => {
      const entries = await connection.list();
      const folders = entries.map(toFolder);
      const folder = folders.find((f) => f.id === folderId);
      if (!folder) return;
      if (folder.kind === "system") {
        throw new ProviderError("forbidden", "The mail provider's own folders can't be removed");
      }
      if (folders.some((f) => f.parentId === folderId)) {
        throw new ProviderError("conflict", `"${folder.name}" still has folders inside it.`);
      }
      const status = await connection.status(folderId, { messages: true });
      if ((status.messages ?? 0) > 0) {
        throw new ProviderError(
          "conflict",
          `"${folder.name}" still has mail in it. Move it somewhere else first.`,
        );
      }
      // Closing it first: some servers refuse to delete the selected folder.
      if (connection.mailbox && connection.mailbox.path === folderId) {
        await connection.mailboxOpen(INBOX, { readOnly: true });
      }
      await connection.mailboxDelete(folderId);
    });
  }

  // --- moving --------------------------------------------------------------

  /**
   * A real MOVE. `removeFromInbox` is ignored, as it is on Outlook: IMAP has
   * no labels, and a copy left in the inbox would be a second message to sort.
   */
  async moveOrLabel(params: MoveOrLabelParams): Promise<MoveResult> {
    const moved = await this.move(params.messageId, params.destinationFolderId, "filing a message");
    return {
      messageId: params.messageId,
      newMessageId: moved.newMessageId,
      destinationFolderId: params.destinationFolderId,
      removedFolderIds: [moved.from],
      undo: {
        messageId: moved.newMessageId,
        restoreFolderIds: [moved.from],
        restoreParentFolderId: moved.from,
      },
    };
  }

  async restoreMessage(params: RestoreParams): Promise<RestoreResult> {
    const destination = params.addFolderIds[0];
    if (!destination) {
      throw new ProviderError(
        "invalid_request",
        "Cannot restore a message without knowing where it came from",
      );
    }
    const moved = await this.move(params.messageId, destination, "putting a message back");
    return { messageId: params.messageId, newMessageId: moved.newMessageId };
  }

  /**
   * The Message-ID header is read before moving and kept across retries. If
   * the connection drops after the server moved the message but before we
   * heard back, the retry finds the source empty — and the header is how it
   * finds the message in the destination instead of reporting a failure for
   * a move that happened.
   */
  private async move(
    messageId: string,
    destination: string,
    label: string,
  ): Promise<{ newMessageId: string; from: string }> {
    const ref = decodeMessageId(messageId);
    if (!ref) throw new ProviderError("invalid_request", "Not an IMAP message id");
    if (ref.folder === destination) return { newMessageId: messageId, from: ref.folder };

    let headerId: string | null = null;

    const newMessageId = await this.deps.session.run(label, async (connection) => {
      const source = await openFolder(connection, ref.folder, false);
      if (source.uidValidity !== ref.uidValidity) {
        throw new ProviderError(
          "not_found",
          "The mail server has reset that folder, so this message can't be found by its old id",
        );
      }

      const [message] = await connection.fetchAll(
        String(ref.uid),
        { uid: true, envelope: true },
        { uid: true },
      );

      if (!message) {
        // Gone from the source. If we know what we were moving, look for it
        // where we were moving it to.
        const found = headerId ? await findByMessageId(connection, destination, headerId) : null;
        if (found) return found;
        throw new ProviderError("not_found", "That message is no longer where it was");
      }
      headerId = message.envelope?.messageId ?? headerId;

      const result = await connection.messageMove(String(ref.uid), destination, { uid: true });
      if (!result) throw new ProviderError("not_found", "That message is no longer where it was");

      const newUid = result.uidMap?.get(ref.uid);
      if (newUid !== undefined && result.uidValidity !== undefined) {
        return encodeMessageId(destination, String(result.uidValidity), newUid);
      }

      // No UIDPLUS answer: find it by header instead.
      const found = headerId ? await findByMessageId(connection, destination, headerId) : null;
      if (found) return found;

      // Moved, but we cannot name it. Keep the old id so the decision is
      // still recorded as applied; an undo of this one will say it's gone.
      return messageId;
    });

    return { newMessageId, from: ref.folder };
  }

  // --- polling -------------------------------------------------------------

  /** IMAP has no push. The poller is the subscription. */
  async subscribe(params: SubscribeParams): Promise<SubscriptionInfo> {
    return {
      subscriptionId: null,
      resource: INBOX,
      clientState: params.clientState,
      expiresAt: null,
      cursor: emptyCursor(),
    };
  }

  async renewSubscription(subscription: SubscriptionInfo): Promise<SubscriptionInfo> {
    return subscription;
  }

  /**
   * One poll of the inbox.
   *
   * - First poll: record where the inbox is now, and report the last day's
   *   mail so nothing that arrived between setup and this poll is missed.
   *   Already-decided messages are filtered out by the sorter.
   * - UIDVALIDITY changed: every stored UID is meaningless. Report what
   *   arrived since the last good poll (by date, not UID) and start over.
   *   `expired` is set so the caller knows it happened.
   * - Otherwise: UIDs above the last one seen, plus unread messages that
   *   have since been read (sort-after-reading waits for exactly that).
   */
  async deltaSync(cursor: DeltaCursor): Promise<DeltaResult> {
    const previous: ImapCursor = cursor.kind === "imap" ? cursor : emptyCursor();
    const now = this.now();

    return this.deps.session.run("checking for new mail", async (connection) => {
      const inbox = await openFolder(connection, INBOX, true);
      const unseen = await unseenInWindow(connection, now);
      const highest = await highestUid(connection);

      const state = previous.inbox;
      const next = (lastUid: number): ImapCursor => ({
        kind: "imap",
        inbox: { uidValidity: inbox.uidValidity, lastUid, unseen },
        polledAt: now.toISOString(),
      });
      const created = (uids: number[]): DeltaChange[] =>
        uids.map((uid) => ({
          messageId: encodeMessageId(INBOX, inbox.uidValidity, uid),
          threadId: null,
          changeType: "created",
          folderIds: [INBOX],
        }));

      if (!state || state.uidValidity !== inbox.uidValidity) {
        const since = state && previous.polledAt
          ? new Date(new Date(previous.polledAt).getTime() - RESYNC_OVERLAP_MS)
          : new Date(now.getTime() - BASELINE_LOOKBACK_MS);
        const recent = await receivedSince(connection, since);
        return {
          changes: created(recent),
          cursor: next(highest),
          expired: state !== null,
        };
      }

      const found = (await connection.search({ uid: `${state.lastUid + 1}:*` }, { uid: true })) || [];
      // "n:*" matches the newest message even when its UID is below n.
      const fresh = found.filter((uid) => uid > state.lastUid).sort((a, b) => a - b);
      const reported = fresh.slice(0, MAX_NEW_PER_POLL);
      const lastUid = reported.length ? reported[reported.length - 1]! : state.lastUid;

      const nowUnseen = new Set(unseen);
      const readSince = state.unseen.filter((uid) => !nowUnseen.has(uid) && uid <= state.lastUid);
      const stillHere = readSince.length
        ? ((await connection.search({ uid: readSince.join(",") }, { uid: true })) || [])
        : [];

      const changes: DeltaChange[] = [
        ...created(reported),
        ...stillHere.map((uid) => ({
          messageId: encodeMessageId(INBOX, inbox.uidValidity, uid),
          threadId: null,
          changeType: "moved" as const,
          folderIds: [INBOX],
        })),
      ];

      return { changes, cursor: next(lastUid), expired: false };
    });
  }
}

// --- helpers ----------------------------------------------------------------

export function emptyCursor(): ImapCursor {
  return { kind: "imap", inbox: null, polledAt: null };
}

interface OpenedFolder {
  path: string;
  uidValidity: string;
  delimiter: string;
}

/**
 * Always a fresh SELECT/EXAMINE, even if the folder is already open. It costs
 * one round trip, and it means the UIDVALIDITY every check below compares
 * against is the server's answer now, not one remembered from earlier.
 */
async function openFolder(
  connection: ImapConnection,
  path: string,
  readOnly: boolean,
): Promise<OpenedFolder> {
  try {
    const opened = await connection.mailboxOpen(path, { readOnly });
    return {
      path: opened.path,
      uidValidity: String(opened.uidValidity),
      delimiter: opened.delimiter,
    };
  } catch (error) {
    const code = (error as { serverResponseCode?: string }).serverResponseCode;
    const status = (error as { responseStatus?: string }).responseStatus;
    if (code === "NONEXISTENT" || status === "NO") {
      throw new ProviderError("not_found", `The folder ${path} no longer exists`);
    }
    throw error;
  }
}

async function highestUid(connection: ImapConnection): Promise<number> {
  // With UIDs, "*" is the highest UID in the folder.
  const [last] = await connection.fetchAll("*", { uid: true }, { uid: true });
  return last?.uid ?? 0;
}

async function unseenInWindow(connection: ImapConnection, now: Date): Promise<number[]> {
  const since = new Date(now.getTime() - UNSEEN_WINDOW_DAYS * 86_400_000);
  const found = (await connection.search({ seen: false, since }, { uid: true })) || [];
  return found.sort((a, b) => b - a).slice(0, MAX_TRACKED_UNSEEN).sort((a, b) => a - b);
}

/** UIDs whose INTERNALDATE is at or after `since`, oldest first. */
async function receivedSince(connection: ImapConnection, since: Date): Promise<number[]> {
  const candidates =
    (await connection.search(
      { since: new Date(since.getTime() - 86_400_000) },
      { uid: true },
    )) || [];
  if (candidates.length === 0) return [];
  const dated = await connection.fetchAll(
    candidates.join(","),
    { uid: true, internalDate: true },
    { uid: true },
  );
  return dated
    .filter((m) => m.internalDate && new Date(m.internalDate).getTime() >= since.getTime())
    .map((m) => m.uid)
    .sort((a, b) => a - b)
    .slice(0, MAX_NEW_PER_POLL);
}

async function findByMessageId(
  connection: ImapConnection,
  folder: string,
  headerId: string,
): Promise<string | null> {
  const opened = await openFolder(connection, folder, true);
  const found = (await connection.search({ header: { "message-id": headerId } }, { uid: true })) || [];
  if (found.length === 0) return null;
  return encodeMessageId(folder, opened.uidValidity, Math.max(...found));
}

async function fetchPreviews(
  connection: ImapConnection,
  messages: FetchMessageObject[],
): Promise<Map<number, string>> {
  const previews = new Map<number, string>();

  // Messages whose text lives in the same part number go in one FETCH.
  const byPart = new Map<string, Array<{ uid: number; part: PreviewPart }>>();
  for (const message of messages) {
    const part = choosePreviewPart(message.bodyStructure);
    if (!part) continue;
    const group = byPart.get(part.part) ?? [];
    group.push({ uid: message.uid, part });
    byPart.set(part.part, group);
  }

  for (const [key, group] of byPart) {
    const fetched = await connection.fetchAll(
      group.map((g) => g.uid).join(","),
      { uid: true, bodyParts: [{ key, start: 0, maxLength: PREVIEW_FETCH_BYTES }] },
      { uid: true },
    );
    for (const message of fetched) {
      const wanted = group.find((g) => g.uid === message.uid);
      // One part was asked for, so the first entry is it, whatever imapflow
      // named the partial range.
      const bytes = message.bodyParts?.values().next().value;
      if (!wanted || !bytes) continue;
      const alreadyDecoded = (message.binaryParts?.size ?? 0) > 0;
      previews.set(
        message.uid,
        decodePreview(bytes, alreadyDecoded ? { ...wanted.part, encoding: "binary" } : wanted.part),
      );
    }
  }
  return previews;
}

function toMetadata(
  message: FetchMessageObject,
  folder: string,
  opened: OpenedFolder,
  preview: string | undefined,
): MessageMetadata {
  const envelope = message.envelope;
  const from = envelope?.from?.[0] ?? envelope?.sender?.[0];
  const received = message.internalDate ?? envelope?.date;
  const headers = parseHeaders(message.headers);

  return {
    id: encodeMessageId(folder, opened.uidValidity, message.uid),
    threadId: null,
    from: { email: (from?.address ?? "").toLowerCase(), name: from?.name || null },
    to: (envelope?.to ?? []).map((a) => (a.address ?? "").toLowerCase()).filter(Boolean),
    subject: envelope?.subject ?? null,
    receivedAt: received ? new Date(received) : new Date(0),
    folderIds: [folder],
    folderPaths: [productPath(folder, opened.delimiter)],
    listId: headers.get("list-id") ?? (headers.has("list-unsubscribe") ? "list-unsubscribe" : null),
    hasAttachments: hasAttachments(message.bodyStructure),
    isUnread: !(message.flags?.has("\\Seen") ?? false),
    ...(preview ? { bodyPreview: preview } : {}),
  };
}

function parseHeaders(raw: Buffer | undefined): Map<string, string> {
  const headers = new Map<string, string>();
  if (!raw) return headers;
  const unfolded = raw.toString("utf8").replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const index = line.indexOf(":");
    if (index <= 0) continue;
    headers.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim());
  }
  return headers;
}

function isSelectable(entry: ListResponse): boolean {
  return !entry.flags.has("\\Noselect") && !entry.flags.has("\\NonExistent");
}

function delimiterOf(entries: ListResponse[]): string {
  return entries.find((e) => e.delimiter)?.delimiter ?? "/";
}

/** A server path in the product's "/"-separated vocabulary. */
function productPath(serverPath: string, delimiter: string): string {
  if (serverPath.toUpperCase() === INBOX) return "Inbox";
  const segments = delimiter ? serverPath.split(delimiter) : [serverPath];
  return normalizePath(segments.map(sanitizeSegment).join("/"));
}

/** The delimiter inside a name would silently nest it; replace it. */
function segmentFor(segment: string, delimiter: string): string {
  const clean = sanitizeSegment(segment);
  return delimiter ? clean.split(delimiter).join(" ").replace(/\s+/g, " ").trim() : clean;
}

function toFolder(entry: ListResponse): ProviderFolder {
  const path = productPath(entry.path, entry.delimiter);
  const system = entry.path.toUpperCase() === INBOX || Boolean(entry.specialUse);
  return {
    id: entry.path,
    name: leafName(path),
    path,
    parentId: entry.parentPath || null,
    kind: system ? "system" : "user",
    messageCount: entry.status?.messages ?? null,
  };
}

interface PageToken {
  v: string;
  b: number;
}

function encodePageToken(token: PageToken): string {
  return Buffer.from(JSON.stringify(token)).toString("base64url");
}

function decodePageToken(raw: string): PageToken {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as PageToken;
    if (typeof parsed.v === "string" && Number.isInteger(parsed.b)) return parsed;
  } catch {
    // fall through
  }
  throw new ProviderError("invalid_request", "Not a page token this adapter issued");
}
