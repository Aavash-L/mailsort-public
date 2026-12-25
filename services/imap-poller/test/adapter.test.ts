import { describe, expect, it } from "vitest";
import { ProviderError } from "@/lib/providers/errors";
import type { ImapCursor } from "@/lib/providers/types";
import { ImapAdapter, emptyCursor } from "../src/adapter";
import { decodeMessageId, encodeMessageId } from "../src/ids";
import { MailboxSession } from "../src/session";
import { FakeImapServer } from "./fake-imap";

const NOW = new Date("2026-09-19T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const daysAgo = (d: number) => hoursAgo(d * 24);

function setup(options: { password?: string } = {}) {
  const server = new FakeImapServer();
  const logins: Array<{ ok: boolean; reason?: string }> = [];
  const session = new MailboxSession({
    open: () => server.connect("me@yahoo.com", options.password ?? server.password),
    sleep: async () => {},
    idleMs: 60_000,
    onLogin: (result) => {
      logins.push(result.ok ? { ok: true } : { ok: false, reason: result.reason });
    },
  });
  const adapter = new ImapAdapter({
    mailboxId: "mbx-1",
    email: "Me@Yahoo.com",
    session,
    now: () => NOW,
  });
  return { server, session, adapter, logins };
}

function mail(overrides: Partial<Parameters<FakeImapServer["deliver"]>[1]> = {}) {
  return {
    from: "news@shop.example",
    subject: "Autumn sale",
    internalDate: hoursAgo(1),
    ...overrides,
  };
}

describe("message ids", () => {
  it("round-trips folders that contain colons", () => {
    const id = encodeMessageId("Clients:Acme", "123", 42);
    expect(decodeMessageId(id)).toEqual({ folder: "Clients:Acme", uidValidity: "123", uid: 42 });
  });

  it("rejects ids from other providers", () => {
    expect(decodeMessageId("AAMkAGI2TG93AAA=")).toBeNull();
    expect(decodeMessageId("18c2f0a1b2c3d4e5")).toBeNull();
  });
});

describe("ImapAdapter folders", () => {
  it("lists selectable folders in product paths, marking special-use ones system", async () => {
    const { server, adapter } = setup();
    server.addFolder("Receipts/Amazon");
    const folders = await adapter.listFolders();

    const byPath = new Map(folders.map((f) => [f.path, f]));
    expect(byPath.get("Inbox")?.kind).toBe("system");
    expect(byPath.get("Bulk Mail")?.kind).toBe("system");
    expect(byPath.get("Receipts/Amazon")).toMatchObject({ kind: "user", id: "Receipts/Amazon", parentId: "Receipts" });
    // "Receipts" exists only as hierarchy (\Noselect) and cannot hold mail.
    expect(byPath.has("Receipts")).toBe(false);
  });

  it("creates missing ancestors and is idempotent", async () => {
    const { server, adapter } = setup();
    const created = await adapter.createFolder("Clients/Acme/Invoices");
    expect(created).toMatchObject({ id: "Clients/Acme/Invoices", path: "Clients/Acme/Invoices" });
    expect([...server.folders.keys()]).toEqual(
      expect.arrayContaining(["Clients", "Clients/Acme", "Clients/Acme/Invoices"]),
    );

    const again = await adapter.createFolder("clients/acme/invoices");
    expect(again.id).toBe("Clients/Acme/Invoices");
    expect(server.commands.filter((c) => c.op === "mailboxCreate")).toHaveLength(3);
  });

  it("never lets a name nest itself through the server's delimiter", async () => {
    const { server, adapter } = setup();
    server.delimiter = ".";
    const created = await adapter.createFolder("Mr. Smith");
    expect(created.id).toBe("Mr Smith");
  });

  it("renames, and answers a child rename that RENAME already did", async () => {
    const { server, adapter } = setup();
    server.addFolder("Work");
    server.addFolder("Work/Projects");

    const renamed = await adapter.renameFolder("Work", "Job");
    expect(renamed).toMatchObject({ id: "Job", path: "Job" });
    expect(server.folders.has("Job/Projects")).toBe(true);

    // folders/operations.ts renames each child after the parent.
    const child = await adapter.renameFolder("Work/Projects", "Job/Projects");
    expect(child.id).toBe("Job/Projects");
  });

  it("refuses to delete a folder that still has mail", async () => {
    const { server, adapter } = setup();
    server.addFolder("Receipts");
    server.deliver("Receipts", mail());
    await expect(adapter.deleteFolder("Receipts")).rejects.toMatchObject({ code: "conflict" });
    expect(server.folders.has("Receipts")).toBe(true);

    server.folder("Receipts").messages = [];
    await adapter.deleteFolder("Receipts");
    expect(server.folders.has("Receipts")).toBe(false);
  });

  it("refuses to rename or delete the provider's own folders", async () => {
    const { adapter } = setup();
    await expect(adapter.renameFolder("INBOX", "Elsewhere")).rejects.toMatchObject({ code: "forbidden" });
    await expect(adapter.deleteFolder("Sent")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("ImapAdapter listing and metadata", () => {
  it("lists the inbox newest first, paged, within the window", async () => {
    const { server, adapter } = setup();
    server.deliver("INBOX", mail({ internalDate: daysAgo(20), subject: "too old" }));
    for (let i = 0; i < 5; i++) server.deliver("INBOX", mail({ internalDate: hoursAgo(10 - i), subject: `m${i}` }));
    server.deliver("Sent", mail({ internalDate: hoursAgo(1), subject: "not ours" }));

    const first = await adapter.listMessages({ since: daysAgo(14), pageSize: 3, includeMetadata: true });
    expect(first.messages.map((m) => m.metadata?.subject)).toEqual(["m4", "m3", "m2"]);
    expect(first.nextPageToken).not.toBeNull();

    const second = await adapter.listMessages({
      since: daysAgo(14),
      pageSize: 3,
      pageToken: first.nextPageToken,
      includeMetadata: true,
    });
    expect(second.messages.map((m) => m.metadata?.subject)).toEqual(["m1", "m0"]);
    expect(second.nextPageToken).toBeNull();
  });

  it("maps headers, flags and structure without fetching any body", async () => {
    const { server, adapter } = setup();
    const uid = server.deliver("INBOX", mail({
      from: "Billing@Acme.example",
      fromName: "Acme Billing",
      subject: "Invoice 42",
      listId: "<billing.acme.example>",
      attachment: true,
      body: "secret body text",
    }));
    const inbox = server.folder("INBOX");

    const [meta] = await adapter.getMessageMetadata([encodeMessageId("INBOX", String(inbox.uidValidity), uid)]);
    expect(meta).toMatchObject({
      from: { email: "billing@acme.example", name: "Acme Billing" },
      subject: "Invoice 42",
      folderIds: ["INBOX"],
      folderPaths: ["Inbox"],
      listId: "<billing.acme.example>",
      hasAttachments: true,
      isUnread: true,
    });
    expect(meta).not.toHaveProperty("bodyPreview");
    const fetches = server.commands.filter((c) => c.op === "fetchAll");
    expect(fetches.every((c) => !(c.args[1] as { bodyParts?: unknown }).bodyParts)).toBe(true);
  });

  it("fetches at most a few KB of one text part for the preview, and caps it at 500 characters", async () => {
    const { server, adapter } = setup();
    const long = "Your order has shipped. ".repeat(200);
    const uids = [
      server.deliver("INBOX", mail({ body: long, encoding: "base64" })),
      server.deliver("INBOX", mail({ body: "Café opens at nine — see you", encoding: "quoted-printable" })),
      server.deliver("INBOX", mail({ body: "<html><style>p{}</style><p>Hello &amp; welcome</p></html>", html: true })),
    ];
    const v = String(server.folder("INBOX").uidValidity);

    const metas = await adapter.getMessageMetadata(
      uids.map((uid) => encodeMessageId("INBOX", v, uid)),
      { includeBodyPreview: true },
    );
    const byUid = new Map(metas.map((m) => [decodeMessageId(m.id)!.uid, m.bodyPreview]));
    expect(byUid.get(uids[0]!)!.length).toBe(500);
    expect(byUid.get(uids[0]!)!.startsWith("Your order has shipped.")).toBe(true);
    expect(byUid.get(uids[1]!)).toBe("Café opens at nine — see you");
    expect(byUid.get(uids[2]!)).toBe("Hello & welcome");

    const bodyFetches = server.commands
      .filter((c) => c.op === "fetchAll")
      .flatMap((c) => (c.args[1] as { bodyParts?: Array<{ maxLength?: number }> }).bodyParts ?? []);
    expect(bodyFetches.length).toBeGreaterThan(0);
    expect(bodyFetches.every((p) => p.maxLength !== undefined && p.maxLength <= 4096)).toBe(true);
    // Opening a message for a preview must not mark it read.
    expect(server.folder("INBOX").messages.every((m) => !m.seen)).toBe(true);
  });

  it("skips ids from before a UIDVALIDITY reset instead of reading whichever message now has that UID", async () => {
    const { server, adapter } = setup();
    server.deliver("INBOX", mail({ subject: "first" }));
    const staleId = encodeMessageId("INBOX", String(server.folder("INBOX").uidValidity), 1);
    server.folder("INBOX").messages = [];
    server.resetUidValidity("INBOX");
    server.deliver("INBOX", mail({ subject: "someone else's uid 1" }));

    expect(await adapter.getMessageMetadata([staleId])).toEqual([]);
  });

  it("fails a paged listing whose folder was reset between pages", async () => {
    const { server, adapter } = setup();
    for (let i = 0; i < 4; i++) server.deliver("INBOX", mail());
    const first = await adapter.listMessages({ pageSize: 2 });
    server.resetUidValidity("INBOX");
    await expect(adapter.listMessages({ pageSize: 2, pageToken: first.nextPageToken })).rejects.toMatchObject({
      code: "cursor_expired",
    });
  });
});

describe("ImapAdapter moving", () => {
  it("moves with MOVE and returns the destination's id, like Outlook", async () => {
    const { server, adapter } = setup();
    server.addFolder("Receipts");
    const uid = server.deliver("INBOX", mail({ messageId: "<a@shop>" }));
    const id = encodeMessageId("INBOX", String(server.folder("INBOX").uidValidity), uid);

    const result = await adapter.moveOrLabel({ messageId: id, destinationFolderId: "Receipts", removeFromInbox: true });
    const moved = decodeMessageId(result.newMessageId)!;
    expect(moved.folder).toBe("Receipts");
    expect(moved.uidValidity).toBe(String(server.folder("Receipts").uidValidity));
    expect(result.removedFolderIds).toEqual(["INBOX"]);
    expect(result.undo).toMatchObject({ messageId: result.newMessageId, restoreParentFolderId: "INBOX" });
    expect(server.folder("INBOX").messages).toHaveLength(0);

    const restored = await adapter.restoreMessage({
      messageId: result.newMessageId,
      addFolderIds: result.undo.restoreFolderIds,
      removeFolderIds: ["Receipts"],
    });
    expect(decodeMessageId(restored.newMessageId)!.folder).toBe("INBOX");
    expect(server.folder("INBOX").messages).toHaveLength(1);
  });

  it("finds the moved message by Message-ID when the server lacks UIDPLUS", async () => {
    const { server, adapter } = setup();
    server.uidPlus = false;
    server.addFolder("Receipts");
    const uid = server.deliver("INBOX", mail({ messageId: "<b@shop>" }));
    const id = encodeMessageId("INBOX", String(server.folder("INBOX").uidValidity), uid);

    const result = await adapter.moveOrLabel({ messageId: id, destinationFolderId: "Receipts" });
    expect(decodeMessageId(result.newMessageId)).toMatchObject({ folder: "Receipts", uid: 1 });
  });

  it("refuses to act on a UID from before a reset", async () => {
    const { server, adapter } = setup();
    server.addFolder("Receipts");
    server.deliver("INBOX", mail());
    const id = encodeMessageId("INBOX", String(server.folder("INBOX").uidValidity), 1);
    server.resetUidValidity("INBOX");

    await expect(adapter.moveOrLabel({ messageId: id, destinationFolderId: "Receipts" })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(server.folder("INBOX").messages).toHaveLength(1);
  });
});

describe("connection drops", () => {
  it("reconnects and finishes a fetch when the socket dies mid-fetch", async () => {
    const { server, adapter } = setup();
    const uid = server.deliver("INBOX", mail({ subject: "survives" }));
    const id = encodeMessageId("INBOX", String(server.folder("INBOX").uidValidity), uid);
    server.dropConnectionOn("fetchAll");

    const [meta] = await adapter.getMessageMetadata([id]);
    expect(meta?.subject).toBe("survives");
    expect(server.logins).toBe(2);
  });

  it("does not report a failure for a move the server completed before the socket died", async () => {
    const { server, adapter } = setup();
    server.addFolder("Receipts");
    const uid = server.deliver("INBOX", mail({ messageId: "<c@shop>" }));
    const id = encodeMessageId("INBOX", String(server.folder("INBOX").uidValidity), uid);
    server.dropConnectionOn("messageMove", 1, true);

    const result = await adapter.moveOrLabel({ messageId: id, destinationFolderId: "Receipts" });
    expect(decodeMessageId(result.newMessageId)).toMatchObject({ folder: "Receipts" });
    // Exactly one copy, in the destination.
    expect(server.folder("Receipts").messages).toHaveLength(1);
    expect(server.folder("INBOX").messages).toHaveLength(0);
  });

  it("gives up with a retryable network error after repeated drops", async () => {
    const { server, adapter } = setup();
    server.dropConnectionOn("list", 5);
    const error = await adapter.listFolders().catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.code).toBe("network");
    expect(error.isRetryable).toBe(true);
  });

  it("retries a connect timeout with backoff", async () => {
    const server = new FakeImapServer();
    const delays: number[] = [];
    const session = new MailboxSession({
      open: () => server.connect("me@yahoo.com", server.password),
      sleep: async (ms) => {
        delays.push(ms);
      },
      baseDelayMs: 1000,
    });
    const adapter = new ImapAdapter({ mailboxId: "m", email: "me@yahoo.com", session });
    server.dropConnectionOn("connect", 2);

    await adapter.listFolders();
    expect(delays).toEqual([1000, 2000]);
  });
});

describe("wrong password", () => {
  it("fails as auth_expired, without retrying, and reports the failed login", async () => {
    const { server, adapter, logins } = setup({ password: "wrong" });
    const error = await adapter.listFolders().catch((e) => e);
    expect(error).toMatchObject({ code: "auth_expired" });
    expect(error.options.providerCode).toBe("wrong_password");
    expect(server.logins).toBe(1);
    expect(logins).toEqual([{ ok: false, reason: "wrong_password" }]);
  });
});

describe("one connection per account", () => {
  it("queues concurrent work on a single connection", async () => {
    const { server, adapter } = setup();
    for (let i = 0; i < 3; i++) server.deliver("INBOX", mail());
    await Promise.all([
      adapter.listFolders(),
      adapter.listMessages({ pageSize: 10 }),
      adapter.getProfile(),
      adapter.deltaSync(emptyCursor()),
    ]);
    expect(server.maxConcurrentConnections).toBe(1);
    expect(server.logins).toBe(1);
  });
});

describe("deltaSync", () => {
  async function poll(adapter: ImapAdapter, cursor: ImapCursor) {
    const result = await adapter.deltaSync(cursor);
    return { ...result, cursor: result.cursor as ImapCursor };
  }

  it("baselines on the first poll and reports only the last day", async () => {
    const { server, adapter } = setup();
    server.deliver("INBOX", mail({ internalDate: daysAgo(3) }));
    const recent = server.deliver("INBOX", mail({ internalDate: hoursAgo(2) }));

    const first = await poll(adapter, emptyCursor());
    expect(first.changes.map((c) => decodeMessageId(c.messageId)!.uid)).toEqual([recent]);
    expect(first.cursor.inbox?.lastUid).toBe(recent);
    expect(first.expired).toBe(false);
  });

  it("reports only UIDs above the last seen, never the newest message twice", async () => {
    const { server, adapter } = setup();
    server.deliver("INBOX", mail({ internalDate: daysAgo(3) }));
    const { cursor } = await poll(adapter, emptyCursor());

    // Nothing new: "lastUid+1:*" still matches the newest message on a real
    // server, and must not be reported again.
    const quiet = await poll(adapter, cursor);
    expect(quiet.changes).toEqual([]);

    const a = server.deliver("INBOX", mail());
    const b = server.deliver("INBOX", mail());
    const busy = await poll(adapter, quiet.cursor);
    expect(busy.changes.map((c) => [decodeMessageId(c.messageId)!.uid, c.changeType])).toEqual([
      [a, "created"],
      [b, "created"],
    ]);
    expect(busy.cursor.inbox?.lastUid).toBe(b);
  });

  it("reports an unread message once it has been read, for sort-after-reading", async () => {
    const { server, adapter } = setup();
    const { cursor } = await poll(adapter, emptyCursor());
    const uid = server.deliver("INBOX", mail());
    const arrived = await poll(adapter, cursor);
    expect(arrived.cursor.inbox?.unseen).toContain(uid);

    server.folder("INBOX").messages.find((m) => m.uid === uid)!.seen = true;
    const read = await poll(adapter, arrived.cursor);
    expect(read.changes).toEqual([
      expect.objectContaining({ changeType: "moved", messageId: expect.stringContaining(`:${uid}:INBOX`) }),
    ]);

    // Read and then filed by the person: gone from the inbox, not reported.
    const other = server.deliver("INBOX", mail());
    const next = await poll(adapter, read.cursor);
    server.folder("INBOX").messages = server.folder("INBOX").messages.filter((m) => m.uid !== other);
    const after = await poll(adapter, next.cursor);
    expect(after.changes).toEqual([]);
  });

  it("resyncs by date when UIDVALIDITY changes, and marks the result expired", async () => {
    const { server, adapter } = setup();
    server.deliver("INBOX", mail({ internalDate: daysAgo(2), subject: "old" }));
    const baseline = await poll(adapter, emptyCursor());
    const polledAt = new Date(baseline.cursor.polledAt!);

    server.deliver("INBOX", mail({ internalDate: new Date(polledAt.getTime() + 30_000), subject: "new" }));
    server.resetUidValidity("INBOX");

    const result = await poll(adapter, {
      ...baseline.cursor,
      polledAt: polledAt.toISOString(),
    });
    expect(result.expired).toBe(true);
    expect(result.cursor.inbox?.uidValidity).toBe(String(server.folder("INBOX").uidValidity));
    const subjects = await adapter.getMessageMetadata(result.changes.map((c) => c.messageId));
    expect(subjects.map((m) => m.subject)).toEqual(["new"]);
  });

  it("subscribe is a no-op that hands back an empty cursor", async () => {
    const { server, adapter } = setup();
    const info = await adapter.subscribe({ notificationUrl: "https://x", clientState: "s" });
    expect(info).toMatchObject({ subscriptionId: null, expiresAt: null, cursor: emptyCursor() });
    expect(server.logins).toBe(0);
  });
});
