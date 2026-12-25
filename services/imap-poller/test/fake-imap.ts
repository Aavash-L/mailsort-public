import type {
  CopyResponseObject,
  FetchMessageObject,
  FetchQueryObject,
  ListOptions,
  ListResponse,
  MailboxObject,
  MessageStructureObject,
  SearchObject,
  StatusObject,
  StatusQuery,
} from "imapflow";
import type { ImapConnection } from "../src/connection";

/**
 * An in-memory IMAP server with the behaviours that bite in production:
 * "n:*" matching the newest message, UIDVALIDITY resets, MOVE with and
 * without UIDPLUS, and sockets that die halfway through a command.
 */

export interface FakeMessage {
  uid: number;
  from: string;
  fromName?: string;
  to?: string[];
  subject: string;
  internalDate: Date;
  seen?: boolean;
  messageId?: string;
  listId?: string;
  body?: string;
  html?: boolean;
  encoding?: "7bit" | "base64" | "quoted-printable";
  charset?: string;
  attachment?: boolean;
}

interface FakeFolder {
  path: string;
  uidValidity: bigint;
  uidNext: number;
  specialUse?: string;
  messages: FakeMessage[];
}

type Op =
  | "connect"
  | "list"
  | "status"
  | "mailboxOpen"
  | "search"
  | "fetchAll"
  | "messageMove"
  | "mailboxCreate"
  | "mailboxRename"
  | "mailboxDelete";

export class FakeImapServer {
  folders = new Map<string, FakeFolder>();
  delimiter = "/";
  uidPlus = true;
  password = "correct-app-password";
  /** Set to make the next logins fail as a real server would. */
  loginResponse: { code?: string; text: string } | null = null;

  openConnections = 0;
  maxConcurrentConnections = 0;
  logins = 0;
  commands: Array<{ op: Op; args: unknown[] }> = [];

  private faults: Array<{ op: Op; remaining: number; afterEffect: boolean }> = [];

  constructor() {
    this.addFolder("INBOX", { specialUse: "\\Inbox" });
    this.addFolder("Sent", { specialUse: "\\Sent" });
    this.addFolder("Trash", { specialUse: "\\Trash" });
    this.addFolder("Bulk Mail", { specialUse: "\\Junk" });
  }

  addFolder(path: string, options: { specialUse?: string; uidValidity?: bigint } = {}) {
    this.folders.set(path, {
      path,
      uidValidity: options.uidValidity ?? BigInt(1000 + this.folders.size),
      uidNext: 1,
      specialUse: options.specialUse,
      messages: [],
    });
  }

  deliver(path: string, message: Omit<FakeMessage, "uid">): number {
    const folder = this.folder(path);
    const uid = folder.uidNext++;
    folder.messages.push({ ...message, uid });
    return uid;
  }

  folder(path: string): FakeFolder {
    const folder = this.folders.get(path);
    if (!folder) throw Object.assign(new Error("NONEXISTENT"), { responseStatus: "NO", serverResponseCode: "NONEXISTENT" });
    return folder;
  }

  /** Renumbers a folder the way a server rebuild does. */
  resetUidValidity(path: string) {
    const folder = this.folder(path);
    folder.uidValidity += 1n;
    folder.uidNext = 1;
    for (const message of folder.messages) message.uid = folder.uidNext++;
  }

  /**
   * The socket dies during the next `times` calls to `op`. With afterEffect
   * the server finishes the work first — the case where a MOVE happened but
   * the client never heard.
   */
  dropConnectionOn(op: Op, times = 1, afterEffect = false) {
    this.faults.push({ op, remaining: times, afterEffect });
  }

  takeFault(op: Op): { afterEffect: boolean } | null {
    const fault = this.faults.find((f) => f.op === op && f.remaining > 0);
    if (!fault) return null;
    fault.remaining--;
    return { afterEffect: fault.afterEffect };
  }

  async connect(user: string, pass: string): Promise<FakeConnection> {
    if (this.takeFault("connect")) throw Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
    this.logins++;
    if (this.loginResponse) {
      throw Object.assign(new Error("Command failed"), {
        authenticationFailed: true,
        responseStatus: "NO",
        serverResponseCode: this.loginResponse.code,
        response: this.loginResponse.text,
      });
    }
    if (pass !== this.password) {
      throw Object.assign(new Error("Command failed"), {
        authenticationFailed: true,
        responseStatus: "NO",
        serverResponseCode: "AUTHENTICATIONFAILED",
        response: "LOGIN Invalid credentials",
      });
    }
    this.openConnections++;
    this.maxConcurrentConnections = Math.max(this.maxConcurrentConnections, this.openConnections);
    return new FakeConnection(this, user);
  }
}

export class FakeConnection implements ImapConnection {
  mailbox: (Pick<MailboxObject, "path" | "uidValidity" | "delimiter" | "readOnly">) | false = false;
  usable = true;

  constructor(
    private readonly server: FakeImapServer,
    readonly user: string,
  ) {}

  private guard(op: Op, args: unknown[]): { afterEffect: boolean } | null {
    if (!this.usable) throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
    this.server.commands.push({ op, args });
    const fault = this.server.takeFault(op);
    if (fault && !fault.afterEffect) this.die();
    return fault;
  }

  private die(): never {
    this.kill();
    throw Object.assign(new Error("Connection closed"), { code: "EConnectionClosed" });
  }

  private kill() {
    if (this.usable) this.server.openConnections--;
    this.usable = false;
    this.mailbox = false;
  }

  async list(options?: ListOptions): Promise<ListResponse[]> {
    this.guard("list", [options]);
    const out: ListResponse[] = [];
    const paths = new Set(this.server.folders.keys());
    // Parents that exist only as hierarchy are listed \Noselect, as on Yahoo.
    for (const path of [...paths]) {
      const parts = path.split(this.server.delimiter);
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join(this.server.delimiter);
        if (!paths.has(parent)) {
          paths.add(parent);
          out.push(entry(parent, this.server.delimiter, new Set(["\\Noselect"])));
        }
      }
    }
    for (const folder of this.server.folders.values()) {
      const item = entry(folder.path, this.server.delimiter, new Set(), folder.specialUse);
      if (options?.statusQuery?.messages) item.status = { path: folder.path, messages: folder.messages.length };
      out.push(item);
    }
    return out;
  }

  async status(path: string, query: StatusQuery): Promise<StatusObject> {
    this.guard("status", [path, query]);
    const folder = this.server.folder(path);
    return {
      path,
      messages: folder.messages.length,
      uidNext: folder.uidNext,
      uidValidity: folder.uidValidity,
      unseen: folder.messages.filter((m) => !m.seen).length,
    };
  }

  async mailboxOpen(path: string, options?: { readOnly?: boolean }): Promise<MailboxObject> {
    this.guard("mailboxOpen", [path, options]);
    const folder = this.server.folder(path);
    const opened = {
      path,
      delimiter: this.server.delimiter,
      flags: new Set<string>(),
      uidValidity: folder.uidValidity,
      uidNext: folder.uidNext,
      exists: folder.messages.length,
      readOnly: options?.readOnly ?? false,
    };
    this.mailbox = opened;
    return opened;
  }

  private selected(): FakeFolder {
    if (!this.mailbox) throw Object.assign(new Error("No mailbox selected"), { responseStatus: "BAD" });
    return this.server.folder(this.mailbox.path);
  }

  async search(query: SearchObject, _options: { uid: true }): Promise<number[] | false> {
    this.guard("search", [query]);
    const folder = this.selected();
    return folder.messages
      .filter((m) => matches(m, query, folder))
      .map((m) => m.uid);
  }

  async fetchAll(
    range: string | number[],
    query: FetchQueryObject,
    _options: { uid: true },
  ): Promise<FetchMessageObject[]> {
    const fault = this.guard("fetchAll", [range, query]);
    if (fault) this.die();
    const folder = this.selected();
    const wanted = resolveRange(String(range), folder);
    return folder.messages
      .filter((m) => wanted.has(m.uid))
      .map((m) => toFetchObject(m, query));
  }

  async messageMove(
    range: string | number[],
    destination: string,
    _options: { uid: true },
  ): Promise<CopyResponseObject | false> {
    const fault = this.guard("messageMove", [range, destination]);
    const source = this.selected();
    const target = this.server.folder(destination);
    const wanted = resolveRange(String(range), source);
    const moving = source.messages.filter((m) => wanted.has(m.uid));
    if (moving.length === 0) return false;

    const uidMap = new Map<number, number>();
    for (const message of moving) {
      const newUid = target.uidNext++;
      uidMap.set(message.uid, newUid);
      target.messages.push({ ...message, uid: newUid });
    }
    source.messages = source.messages.filter((m) => !wanted.has(m.uid));
    if (fault?.afterEffect) this.die();

    return this.server.uidPlus
      ? { path: source.path, destination, uidValidity: target.uidValidity, uidMap }
      : { path: source.path, destination };
  }

  async mailboxCreate(path: string | string[]) {
    const full = Array.isArray(path) ? path.join(this.server.delimiter) : path;
    this.guard("mailboxCreate", [full]);
    if (this.server.folders.has(full)) return { path: full, created: false };
    this.server.addFolder(full);
    return { path: full, created: true };
  }

  async mailboxRename(path: string, newPath: string | string[]) {
    const full = Array.isArray(newPath) ? newPath.join(this.server.delimiter) : newPath;
    this.guard("mailboxRename", [path, full]);
    this.server.folder(path);
    // RENAME takes the children with it (RFC 3501 §6.3.5).
    for (const [key, folder] of [...this.server.folders]) {
      if (key === path || key.startsWith(path + this.server.delimiter)) {
        this.server.folders.delete(key);
        const renamed = full + key.slice(path.length);
        folder.path = renamed;
        this.server.folders.set(renamed, folder);
      }
    }
    return { path, newPath: full };
  }

  async mailboxDelete(path: string) {
    this.guard("mailboxDelete", [path]);
    this.server.folder(path);
    this.server.folders.delete(path);
    return { path };
  }

  async logout() {
    this.kill();
  }

  close() {
    this.kill();
  }
}

function entry(path: string, delimiter: string, flags: Set<string>, specialUse?: string): ListResponse {
  const parts = path.split(delimiter);
  return {
    path,
    pathAsListed: path,
    name: parts[parts.length - 1]!,
    delimiter,
    parent: parts.slice(0, -1),
    parentPath: parts.slice(0, -1).join(delimiter),
    flags,
    specialUse,
    listed: true,
    subscribed: true,
  };
}

/** UID sets, including the "n:*" rule that trips up naive pollers. */
function resolveRange(range: string, folder: FakeFolder): Set<number> {
  const uids = folder.messages.map((m) => m.uid);
  const max = uids.length ? Math.max(...uids) : 0;
  const out = new Set<number>();
  for (const part of range.split(",")) {
    if (part === "*") {
      if (max) out.add(max);
      continue;
    }
    const [a, b] = part.split(":");
    if (b === undefined) {
      out.add(Number(a));
      continue;
    }
    const lo = Number(a);
    const hi = b === "*" ? max : Number(b);
    const [from, to] = lo <= hi ? [lo, hi] : [hi, lo];
    for (const uid of uids) if (uid >= from && uid <= to) out.add(uid);
  }
  return out;
}

function dayStart(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function matches(message: FakeMessage, query: SearchObject, folder: FakeFolder): boolean {
  if (query.uid !== undefined && !resolveRange(String(query.uid), folder).has(message.uid)) return false;
  if (query.seen === false && message.seen) return false;
  if (query.seen === true && !message.seen) return false;
  if (query.since && dayStart(message.internalDate) < dayStart(new Date(query.since))) return false;
  if (query.before && dayStart(message.internalDate) >= dayStart(new Date(query.before))) return false;
  const headerId = query.header?.["message-id"];
  if (typeof headerId === "string" && message.messageId !== headerId) return false;
  return true;
}

function structureOf(message: FakeMessage): MessageStructureObject {
  const text: MessageStructureObject = {
    part: "1",
    type: message.html ? "text/html" : "text/plain",
    parameters: { charset: message.charset ?? "utf-8" },
    encoding: message.encoding ?? "7bit",
  };
  if (!message.attachment) return { ...text, part: undefined };
  return {
    type: "multipart/mixed",
    childNodes: [
      text,
      {
        part: "2",
        type: "application/pdf",
        disposition: "attachment",
        dispositionParameters: { filename: "invoice.pdf" },
        encoding: "base64",
      },
    ],
  };
}

function encodedBody(message: FakeMessage): Buffer {
  const raw = Buffer.from(message.body ?? "", (message.charset ?? "utf-8") === "iso-8859-1" ? "latin1" : "utf8");
  if (message.encoding === "base64") return Buffer.from(raw.toString("base64").replace(/.{76}/g, "$&\r\n"));
  if (message.encoding === "quoted-printable") {
    let out = "";
    for (const byte of raw) {
      out += byte > 126 || byte === 61 ? `=${byte.toString(16).toUpperCase().padStart(2, "0")}` : String.fromCharCode(byte);
    }
    return Buffer.from(out.replace(/.{72}/g, "$&=\r\n"));
  }
  return raw;
}

function toFetchObject(message: FakeMessage, query: FetchQueryObject): FetchMessageObject {
  const out: FetchMessageObject = { seq: message.uid, uid: message.uid };
  if (query.envelope) {
    out.envelope = {
      subject: message.subject,
      messageId: message.messageId,
      date: message.internalDate,
      from: [{ address: message.from, name: message.fromName }],
      to: (message.to ?? ["me@yahoo.com"]).map((address) => ({ address })),
    };
  }
  if (query.flags) out.flags = new Set(message.seen ? ["\\Seen"] : []);
  if (query.internalDate) out.internalDate = message.internalDate;
  if (query.bodyStructure) out.bodyStructure = structureOf(message);
  if (query.headers) {
    const lines = [];
    if (message.listId) lines.push(`List-Id: ${message.listId}`);
    out.headers = Buffer.from(lines.join("\r\n") + "\r\n\r\n");
  }
  if (query.bodyParts) {
    out.bodyParts = new Map();
    for (const spec of query.bodyParts) {
      const key = typeof spec === "string" ? spec : spec.key;
      const max = typeof spec === "string" ? undefined : spec.maxLength;
      const body = encodedBody(message);
      out.bodyParts.set(`${key}<0>`, max ? body.subarray(0, max) : body);
    }
  }
  return out;
}
