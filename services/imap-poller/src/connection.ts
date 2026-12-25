import { ImapFlow } from "imapflow";
import type {
  CopyResponseObject,
  FetchMessageObject,
  FetchQueryObject,
  ListOptions,
  ListResponse,
  MailboxCreateResponse,
  MailboxObject,
  MailboxRenameResponse,
  SearchObject,
  StatusObject,
  StatusQuery,
} from "imapflow";

/**
 * The slice of imapflow the adapter actually uses.
 *
 * Written against this rather than ImapFlow directly so the unit tests can
 * drive the adapter with an in-memory server. ImapFlow satisfies it
 * structurally; `createImapFlowConnection` below is the proof the compiler
 * checks.
 */
export interface ImapConnection {
  /** The currently selected mailbox, if any. */
  readonly mailbox: Pick<MailboxObject, "path" | "uidValidity" | "delimiter" | "readOnly"> | false;
  readonly usable: boolean;

  list(options?: ListOptions): Promise<ListResponse[]>;
  status(path: string, query: StatusQuery): Promise<StatusObject>;
  mailboxOpen(path: string, options?: { readOnly?: boolean }): Promise<MailboxObject>;
  search(query: SearchObject, options: { uid: true }): Promise<number[] | false | undefined>;
  fetchAll(
    range: string | number[],
    query: FetchQueryObject,
    options: { uid: true },
  ): Promise<FetchMessageObject[]>;
  messageMove(
    range: string | number[],
    destination: string,
    options: { uid: true },
  ): Promise<CopyResponseObject | false>;
  mailboxCreate(path: string | string[]): Promise<MailboxCreateResponse>;
  mailboxRename(path: string, newPath: string | string[]): Promise<MailboxRenameResponse>;
  mailboxDelete(path: string): Promise<unknown>;
  logout(): Promise<void>;
  close(): void;
}

export interface ImapServerConfig {
  host: string;
  port: number;
  secure: boolean;
}

export interface ImapLogin {
  user: string;
  pass: string;
}

export type ConnectionFactory = () => Promise<ImapConnection>;

/**
 * A real connection. Every option here is a deliberate choice for a
 * short-lived, one-at-a-time session:
 *
 * - no auto-IDLE: we poll, and IDLE would hold the account's connection slot
 * - no logger: imapflow's default logs protocol lines, and a protocol line
 *   can carry a subject or an address. Nothing about a mailbox is logged.
 * - bounded timeouts, so a hung Yahoo socket cannot pin a poll forever
 */
export async function createImapFlowConnection(
  server: ImapServerConfig,
  login: ImapLogin,
): Promise<ImapConnection> {
  const client = new ImapFlow({
    host: server.host,
    port: server.port,
    secure: server.secure,
    auth: { user: login.user, pass: login.pass },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    clientInfo: { name: "Mailsort" },
  });

  // An 'error' event with no listener would crash the process. The failure
  // still surfaces through the pending command's rejection.
  client.on("error", () => {});

  try {
    await client.connect();
  } catch (error) {
    // A rejected LOGIN leaves the socket open. Left alone it would hold the
    // account's one connection slot until the server timed it out.
    client.close();
    throw error;
  }
  const connection: ImapConnection = client;
  return connection;
}
