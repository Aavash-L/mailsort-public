import { describe, expect, it, vi } from "vitest";
import { OutlookAdapter, maxExpiry } from "@/lib/providers/outlook";
import { DEFAULT_RETRY } from "@/lib/providers/http";
import { ProviderError } from "@/lib/providers/errors";

const retry = { ...DEFAULT_RETRY, maxAttempts: 2, sleep: async () => {}, jitter: () => 1 };

function build(
  handler: (url: string, init?: RequestInit) => unknown,
  opts: { userPrincipalName?: string } = {},
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const result = handler(String(url), init);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result ?? {}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;

  return {
    calls,
    outlook: new OutlookAdapter({
      mailboxId: `mb-${Math.random()}`,
      getAccessToken: async () => "token",
      fetchImpl: impl,
      retry,
      ...opts,
    }),
  };
}

function err(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const TOP_FOLDERS = {
  value: [
    { id: "inbox-id", displayName: "Inbox", childFolderCount: 0, totalItemCount: 100 },
    { id: "clients-id", displayName: "Clients", childFolderCount: 1 },
  ],
};
const CLIENT_CHILDREN = {
  value: [{ id: "acme-id", displayName: "Acme", childFolderCount: 0 }],
};

function folderHandler(url: string) {
  if (url.includes("/mailFolders/clients-id/childFolders")) return CLIENT_CHILDREN;
  if (url.includes("/mailFolders?")) return TOP_FOLDERS;
  return {};
}

describe("OutlookAdapter.listMessages", () => {
  it("selects metadata fields and never the body", async () => {
    const { outlook, calls } = build(() => ({ value: [] }));
    await outlook.listMessages({ since: new Date("2026-09-01T00:00:00Z") });

    const select = new URL(calls[0]!.url).searchParams.get("$select")!;
    expect(select).toContain("from");
    expect(select).toContain("receivedDateTime");
    expect(select).not.toContain("body");
    expect(select).not.toContain("uniqueBody");
    expect(select).not.toContain("bodyPreview");
  });

  it("filters to the window and orders newest first", async () => {
    const { outlook, calls } = build(() => ({ value: [] }));
    const since = new Date("2026-09-01T00:00:00Z");
    await outlook.listMessages({ since, until: new Date("2026-09-15T00:00:00Z") });

    const params = new URL(calls[0]!.url).searchParams;
    expect(params.get("$orderby")).toBe("receivedDateTime desc");
    expect(params.get("$filter")).toContain(`receivedDateTime ge ${since.toISOString()}`);
    expect(params.get("$filter")).toContain("and");
  });

  it("follows a nextLink verbatim, since it already encodes the query", async () => {
    const nextLink = "https://graph.microsoft.com/v1.0/me/messages?$skiptoken=XYZ";
    const { outlook, calls } = build(() => ({ value: [] }));
    await outlook.listMessages({ pageToken: nextLink });
    expect(calls[0]!.url).toBe(nextLink);
  });

  it("returns metadata inline, sparing a second round trip", async () => {
    const { outlook } = build((url) => {
      if (url.includes("/mailFolders")) return folderHandler(url);
      return {
        value: [
          {
            id: "m1",
            conversationId: "c1",
            subject: "Invoice 42",
            from: { emailAddress: { address: "Billing@Acme.com", name: "Acme Billing" } },
            toRecipients: [{ emailAddress: { address: "me@example.com" } }],
            receivedDateTime: "2026-09-05T10:00:00Z",
            parentFolderId: "inbox-id",
            hasAttachments: true,
            isRead: false,
          },
        ],
        "@odata.nextLink": "https://graph.microsoft.com/next",
      };
    });

    const result = await outlook.listMessages({ includeMetadata: true });
    const meta = result.messages[0]!.metadata!;

    expect(meta.from).toEqual({ email: "billing@acme.com", name: "Acme Billing" });
    expect(meta.subject).toBe("Invoice 42");
    expect(meta.hasAttachments).toBe(true);
    expect(meta.isUnread).toBe(true);
    expect(meta.folderPaths).toEqual(["Inbox"]);
    expect(result.nextPageToken).toBe("https://graph.microsoft.com/next");
  });

  it("addresses a shared mailbox by its own principal name", async () => {
    const { outlook, calls } = build(() => ({ value: [] }), {
      userPrincipalName: "billing@contoso.com",
    });
    await outlook.listMessages({});
    expect(calls[0]!.url).toContain("/users/billing%40contoso.com/messages");
    expect(calls[0]!.url).not.toContain("/me/messages");
  });
});

describe("OutlookAdapter.listFolders", () => {
  it("walks the tree and builds full paths", async () => {
    const { outlook } = build(folderHandler);
    const folders = await outlook.listFolders();

    expect(folders.map((f) => f.path).sort()).toEqual(["Clients", "Clients/Acme", "Inbox"]);
    const acme = folders.find((f) => f.path === "Clients/Acme")!;
    expect(acme.parentId).toBe("clients-id");
  });

  it("marks well-known folders as system so we never file into them", async () => {
    const { outlook } = build(folderHandler);
    const folders = await outlook.listFolders();
    expect(folders.find((f) => f.path === "Inbox")!.kind).toBe("system");
    expect(folders.find((f) => f.path === "Clients")!.kind).toBe("user");
  });

  it("does not descend into folders with no children", async () => {
    const { outlook, calls } = build(folderHandler);
    await outlook.listFolders();
    expect(calls.some((c) => c.url.includes("/mailFolders/inbox-id/childFolders"))).toBe(false);
  });

  it("caches the tree", async () => {
    const { outlook, calls } = build(folderHandler);
    await outlook.listFolders();
    const first = calls.length;
    await outlook.listFolders();
    expect(calls).toHaveLength(first);
  });
});

describe("OutlookAdapter.createFolder", () => {
  it("creates each level under the right parent", async () => {
    const created: Array<{ url: string; name: string }> = [];
    const { outlook } = build((url, init) => {
      if (init?.method === "POST") {
        const name = JSON.parse(String(init.body)).displayName as string;
        created.push({ url, name });
        return { id: `${name.toLowerCase()}-id`, displayName: name };
      }
      return folderHandler(url);
    });

    await outlook.createFolder("Brand Deals/Nike");

    expect(created[0]!.name).toBe("Brand Deals");
    expect(created[0]!.url).toMatch(/\/me\/mailFolders$/);
    expect(created[1]!.name).toBe("Nike");
    // The child must be created under the parent that was just made.
    expect(created[1]!.url).toContain("/mailFolders/brand%20deals-id/childFolders");
  });

  it("reuses an existing branch", async () => {
    const created: string[] = [];
    const { outlook } = build((url, init) => {
      if (init?.method === "POST") {
        const name = JSON.parse(String(init.body)).displayName as string;
        created.push(name);
        return { id: "new-id", displayName: name };
      }
      return folderHandler(url);
    });

    await outlook.createFolder("Clients/Acme/Invoices");
    expect(created).toEqual(["Invoices"]);
  });

  it("adopts the existing folder on a 409 race", async () => {
    let attempted = false;
    const { outlook } = build((url, init) => {
      if (init?.method === "POST") {
        attempted = true;
        return err(409, { error: { code: "ErrorFolderExists", message: "exists" } });
      }
      if (url.includes("/mailFolders/clients-id/childFolders")) return CLIENT_CHILDREN;
      if (url.includes("/mailFolders?")) {
        return attempted
          ? { value: [...TOP_FOLDERS.value, { id: "raced-id", displayName: "Receipts" }] }
          : TOP_FOLDERS;
      }
      return {};
    });

    const folder = await outlook.createFolder("Receipts");
    expect(folder.id).toBe("raced-id");
  });

  it("refuses an empty path", async () => {
    const { outlook } = build(folderHandler);
    await expect(outlook.createFolder(" / ")).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("OutlookAdapter.moveOrLabel", () => {
  it("moves the message and reports the new id Graph mints", async () => {
    const { outlook, calls } = build((url, init) => {
      if (url.includes("/move")) return { id: "new-message-id", parentFolderId: "acme-id" };
      if (init?.method === undefined || init.method === "GET") {
        return { id: "m1", parentFolderId: "inbox-id" };
      }
      return {};
    });

    const result = await outlook.moveOrLabel({
      messageId: "m1",
      destinationFolderId: "acme-id",
    });

    expect(result.messageId).toBe("m1");
    // Outlook recreates the message on move; losing this id breaks idempotency.
    expect(result.newMessageId).toBe("new-message-id");
    expect(result.removedFolderIds).toEqual(["inbox-id"]);
    expect(result.undo).toEqual({
      messageId: "new-message-id",
      restoreFolderIds: ["inbox-id"],
      restoreParentFolderId: "inbox-id",
    });

    const moveCall = calls.find((c) => c.url.includes("/move"))!;
    expect(JSON.parse(String(moveCall.init!.body))).toEqual({ destinationId: "acme-id" });
  });

  it("never deletes", async () => {
    const { outlook, calls } = build((url) =>
      url.includes("/move")
        ? { id: "new-id", parentFolderId: "acme-id" }
        : { id: "m1", parentFolderId: "inbox-id" },
    );
    await outlook.moveOrLabel({ messageId: "m1", destinationFolderId: "acme-id" });
    for (const call of calls) {
      expect(call.init?.method).not.toBe("DELETE");
      expect(call.url).not.toContain("deleteditems");
    }
  });
});

describe("OutlookAdapter subscriptions", () => {
  it("stays inside Graph's expiry ceiling", () => {
    const now = new Date("2026-09-10T00:00:00Z");
    const expiry = maxExpiry(now);
    const minutes = (expiry.getTime() - now.getTime()) / 60_000;
    expect(minutes).toBeLessThan(4230);
    expect(minutes).toBeGreaterThan(4000);
  });

  it("subscribes with a client state we can verify on the callback", async () => {
    let body: Record<string, unknown> = {};
    const { outlook } = build((_url, init) => {
      body = JSON.parse(String(init!.body));
      return { id: "sub-1", resource: "me/messages", expirationDateTime: "2026-09-13T00:00:00Z" };
    });

    const info = await outlook.subscribe({
      notificationUrl: "https://app.test/webhook",
      clientState: "shared-secret",
    });

    expect(body.changeType).toBe("created,updated");
    expect(body.clientState).toBe("shared-secret");
    expect(body.resource).toBe("me/messages");
    expect(info.subscriptionId).toBe("sub-1");
  });

  it("recreates a subscription Graph has forgotten rather than leaving it unwatched", async () => {
    let patched = false;
    const { outlook } = build((url, init) => {
      if (init?.method === "PATCH") {
        patched = true;
        return err(404, { error: { code: "ResourceNotFound", message: "gone" } });
      }
      if (init?.method === "POST") return { id: "sub-2", expirationDateTime: "2026-09-13T00:00:00Z" };
      return {};
    });

    const renewed = await outlook.renewSubscription(
      {
        subscriptionId: "sub-1",
        resource: "me/messages",
        clientState: "s",
        expiresAt: new Date(),
        cursor: { kind: "outlook", links: {} },
      },
      { notificationUrl: "https://app.test/webhook", clientState: "s" },
    );

    expect(patched).toBe(true);
    expect(renewed.subscriptionId).toBe("sub-2");
  });
});

describe("OutlookAdapter.deltaSync", () => {
  it("tracks a delta link per folder and reports changes", async () => {
    const { outlook } = build((url) => {
      if (url.includes("/messages/delta")) {
        const folder = url.includes("inbox-id") ? "inbox-id" : "other";
        return {
          value: [
            {
              id: `msg-${folder}`,
              conversationId: "c1",
              parentFolderId: folder,
              receivedDateTime: "2026-09-05T10:00:00Z",
              from: { emailAddress: { address: "a@b.com" } },
            },
          ],
          "@odata.deltaLink": `https://graph.microsoft.com/delta?token=${folder}`,
        };
      }
      return folderHandler(url);
    });

    const result = await outlook.deltaSync({ kind: "outlook", links: {} });

    expect(result.expired).toBe(false);
    const cursor = result.cursor as { kind: "outlook"; links: Record<string, string> };
    expect(Object.keys(cursor.links).length).toBeGreaterThan(0);
    expect(result.changes.length).toBeGreaterThan(0);
  });

  it("keeps going when one folder's token has gone stale", async () => {
    const { outlook } = build((url) => {
      if (url.includes("/messages/delta")) {
        if (url.includes("acme-id")) {
          return err(410, { error: { code: "resyncRequired", message: "stale" } });
        }
        return { value: [], "@odata.deltaLink": "https://graph.microsoft.com/delta?t=1" };
      }
      return folderHandler(url);
    });

    const result = await outlook.deltaSync({ kind: "outlook", links: {} });
    expect(result.expired).toBe(true);
    // The healthy folders still produced usable links.
    const cursor = result.cursor as { kind: "outlook"; links: Record<string, string> };
    expect(Object.keys(cursor.links).length).toBeGreaterThan(0);
  });

  it("treats a Gmail cursor as unusable rather than guessing", async () => {
    const { outlook, calls } = build(folderHandler);
    const result = await outlook.deltaSync({ kind: "gmail", historyId: "1" });
    expect(result.expired).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("body preview :: opt-in only, never implicit", () => {
  const message = {
    id: "m1",
    conversationId: "c1",
    subject: "Invoice",
    from: { emailAddress: { address: "a@b.com" } },
    receivedDateTime: "2026-09-05T10:00:00Z",
    parentFolderId: "inbox-id",
    bodyPreview: "Please find the campaign brief attached",
  };

  it("does not ask Graph for bodyPreview by default", async () => {
    const { outlook, calls } = build(() => ({ value: [] }));
    await outlook.listMessages({});
    expect(new URL(calls[0]!.url).searchParams.get("$select")).not.toContain(
      "bodyPreview",
    );
  });

  it("asks for it only when requested", async () => {
    const { outlook, calls } = build(() => ({ value: [] }));
    await outlook.listMessages({ includeBodyPreview: true });
    expect(new URL(calls[0]!.url).searchParams.get("$select")).toContain(
      "bodyPreview",
    );
  });

  it("omits the key from metadata unless requested", async () => {
    const { outlook } = build((url) =>
      url.includes("/mailFolders") ? folderHandler(url) : { value: [message] },
    );
    const result = await outlook.listMessages({ includeMetadata: true });
    expect(result.messages[0]!.metadata).not.toHaveProperty("bodyPreview");
  });

  it("includes it when requested", async () => {
    const { outlook } = build((url) =>
      url.includes("/mailFolders") ? folderHandler(url) : { value: [message] },
    );
    const result = await outlook.listMessages({
      includeMetadata: true,
      includeBodyPreview: true,
    });
    expect(result.messages[0]!.metadata!.bodyPreview).toContain("campaign brief");
  });
});
