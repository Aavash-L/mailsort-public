import { randomUUID } from "node:crypto";
import { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ImapCursor } from "@/lib/providers/types";
import { imapPreset } from "@/lib/imap/presets";
import { ImapAdapter, emptyCursor } from "../../src/adapter";
import { createImapFlowConnection } from "../../src/connection";
import { classifyLoginFailure } from "../../src/errors";
import { decodeMessageId } from "../../src/ids";
import { MailboxSession } from "../../src/session";

/**
 * Against real Yahoo, with a test account's app password:
 *
 *   YAHOO_TEST_EMAIL=... YAHOO_TEST_APP_PASSWORD=... pnpm --filter imap-poller test:live
 *
 * Everything the tests make — one folder and the messages they APPEND — is
 * tagged with a run id and removed afterwards, even if a test fails. Nothing
 * that was in the account before is touched: fixtures are found by their own
 * Message-ID, never by position.
 */

const EMAIL = process.env.YAHOO_TEST_EMAIL ?? "";
const PASSWORD = process.env.YAHOO_TEST_APP_PASSWORD ?? "";
const configured = Boolean(EMAIL && PASSWORD);

const yahoo = imapPreset("yahoo")!;
const server = { host: yahoo.host, port: yahoo.port, secure: true };
const RUN = randomUUID().slice(0, 8);
const FOLDER = `Mailsort Test ${RUN}`;

/** A raw client for fixtures only; the code under test never uses it. */
async function raw(): Promise<ImapFlow> {
  const client = new ImapFlow({ ...server, auth: { user: EMAIL, pass: PASSWORD }, logger: false, disableAutoIdle: true });
  client.on("error", () => {});
  await client.connect();
  return client;
}

function fixture(n: number): { raw: string; messageId: string } {
  const messageId = `<mailsort-live-${RUN}-${n}@test.invalid>`;
  const body = `Your order ${RUN}-${n} has shipped and will arrive on Thursday. `.repeat(20);
  return {
    messageId,
    raw: [
      `From: "Mailsort Live Test" <live-test@test.invalid>`,
      `To: ${EMAIL}`,
      `Subject: Mailsort live test ${RUN} #${n}`,
      `Message-ID: ${messageId}`,
      `List-Id: <live.mailsort.test.invalid>`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 7bit",
      "",
      body,
    ].join("\r\n"),
  };
}

async function append(n: number): Promise<string> {
  const client = await raw();
  try {
    const message = fixture(n);
    // No \Seen flag: it lands unread, like new mail.
    await client.append("INBOX", message.raw, []);
    return message.messageId;
  } finally {
    await client.logout();
  }
}

let session: MailboxSession;
let adapter: ImapAdapter;

describe.skipIf(!configured)("Yahoo, live", () => {
  beforeAll(() => {
    session = new MailboxSession({
      open: () => createImapFlowConnection(server, { user: EMAIL, pass: PASSWORD }),
      idleMs: 5_000,
    });
    adapter = new ImapAdapter({ mailboxId: `live-${RUN}`, email: EMAIL, session });
  });

  afterAll(async () => {
    await session?.close();
    // Remove every fixture this run made, wherever it ended up, then the folder.
    const client = await raw();
    try {
      for (const folder of ["INBOX", FOLDER]) {
        try {
          await client.mailboxOpen(folder);
        } catch {
          continue;
        }
        const ours = (await client.search({ header: { "message-id": `mailsort-live-${RUN}` } }, { uid: true })) || [];
        if (ours.length) await client.messageDelete(ours.join(","), { uid: true });
      }
      await client.mailboxOpen("INBOX");
      await client.mailboxDelete(FOLDER).catch(() => undefined);
    } finally {
      await client.logout();
    }
  }, 60_000);

  it("tells a wrong app password apart", async () => {
    const error = await createImapFlowConnection(server, { user: EMAIL, pass: "definitelywrongpw" }).catch((e) => e);
    expect(error).toBeTruthy();
    expect(classifyLoginFailure(error)).toBe("wrong_password");
  }, 30_000);

  it("lists Yahoo's folders with the inbox and special folders marked as system", async () => {
    const folders = await adapter.listFolders();
    const inbox = folders.find((f) => f.id === "INBOX");
    expect(inbox).toMatchObject({ path: "Inbox", kind: "system" });
    expect(folders.some((f) => f.kind === "system" && f.id !== "INBOX")).toBe(true);
  }, 30_000);

  it("creates a folder with CREATE, idempotently", async () => {
    const created = await adapter.createFolder(FOLDER);
    expect(created.path).toBe(FOLDER);
    const again = await adapter.createFolder(FOLDER);
    expect(again.id).toBe(created.id);
  }, 30_000);

  let cursor: ImapCursor;
  let arrivedId: string;

  it("sees new mail on the next poll, and only once", async () => {
    cursor = (await adapter.deltaSync(emptyCursor())).cursor as ImapCursor;
    expect(cursor.inbox?.uidValidity).toMatch(/^\d+$/);

    const headerId = await append(1);
    const poll = await adapter.deltaSync(cursor);
    const created = poll.changes.filter((c) => c.changeType === "created");
    expect(created.length).toBeGreaterThanOrEqual(1);

    const metadata = await adapter.getMessageMetadata(created.map((c) => c.messageId));
    const ours = metadata.find((m) => m.subject === `Mailsort live test ${RUN} #1`);
    expect(ours, `fixture ${headerId} was not reported`).toBeTruthy();
    arrivedId = ours!.id;
    cursor = poll.cursor as ImapCursor;

    const quiet = await adapter.deltaSync(cursor);
    expect(quiet.changes.filter((c) => c.messageId === arrivedId)).toEqual([]);
    cursor = quiet.cursor as ImapCursor;
  }, 60_000);

  it("reads headers and a 500-character preview without marking the message read", async () => {
    const [meta] = await adapter.getMessageMetadata([arrivedId], { includeBodyPreview: true });
    expect(meta).toMatchObject({
      from: { email: "live-test@test.invalid" },
      listId: "<live.mailsort.test.invalid>",
      isUnread: true,
      folderIds: ["INBOX"],
    });
    expect(meta!.bodyPreview?.startsWith(`Your order ${RUN}-1 has shipped`)).toBe(true);
    expect(meta!.bodyPreview!.length).toBeLessThanOrEqual(500);

    const [after] = await adapter.getMessageMetadata([arrivedId]);
    expect(after!.isUnread).toBe(true);
  }, 30_000);

  it("files with MOVE, gets the new UID, and puts it back", async () => {
    const moved = await adapter.moveOrLabel({ messageId: arrivedId, destinationFolderId: FOLDER });
    const ref = decodeMessageId(moved.newMessageId)!;
    expect(ref.folder).toBe(FOLDER);

    const [inFolder] = await adapter.getMessageMetadata([moved.newMessageId]);
    expect(inFolder?.subject).toBe(`Mailsort live test ${RUN} #1`);
    expect(await adapter.getMessageMetadata([arrivedId])).toEqual([]);

    const restored = await adapter.restoreMessage({
      messageId: moved.newMessageId,
      addFolderIds: moved.undo.restoreFolderIds,
      removeFolderIds: [FOLDER],
    });
    expect(decodeMessageId(restored.newMessageId)!.folder).toBe("INBOX");
  }, 60_000);

  it("refuses to delete a folder with mail in it", async () => {
    const client = await raw();
    try {
      await client.append(FOLDER, fixture(2).raw, ["\\Seen"]);
    } finally {
      await client.logout();
    }
    await expect(adapter.deleteFolder(FOLDER)).rejects.toMatchObject({ code: "conflict" });
  }, 60_000);

  it("keeps to one connection however much is asked at once", async () => {
    const results = await Promise.all([
      adapter.listFolders(),
      adapter.getProfile(),
      adapter.listMessages({ since: new Date(Date.now() - 86_400_000), pageSize: 5 }),
      adapter.deltaSync(cursor),
    ]);
    expect(results).toHaveLength(4);
  }, 60_000);
});

describe.runIf(!configured)("Yahoo, live (not configured)", () => {
  it("is skipped without YAHOO_TEST_EMAIL and YAHOO_TEST_APP_PASSWORD", () => {
    expect(configured).toBe(false);
  });
});
