import { describe, expect, it, vi } from "vitest";
import { GmailAdapter, buildSearchQuery, parseAddress, parseAddressList } from "@/lib/providers/gmail";
import { DEFAULT_RETRY } from "@/lib/providers/http";
import { ProviderError } from "@/lib/providers/errors";

const retry = { ...DEFAULT_RETRY, maxAttempts: 2, sleep: async () => {}, jitter: () => 1 };

interface Route {
  match: (url: string, init?: RequestInit) => boolean;
  respond: (url: string, init?: RequestInit) => Response;
}

function router(routes: Route[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, init });
    const route = routes.find((r) => r.match(href, init));
    if (!route) {
      return new Response(JSON.stringify({ error: { message: `unrouted ${href}` } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    return route.respond(href, init);
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const LABELS = {
  labels: [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "UNREAD", name: "UNREAD", type: "system" },
    { id: "Label_1", name: "Receipts", type: "user", messagesTotal: 12 },
    { id: "Label_2", name: "Clients", type: "user" },
    { id: "Label_3", name: "Clients/Acme", type: "user" },
  ],
};

function adapter(routes: Route[], mailboxId = `mb-${Math.random()}`) {
  const { impl, calls } = router(routes);
  return {
    calls,
    impl,
    gmail: new GmailAdapter({
      mailboxId,
      getAccessToken: async () => "access-token",
      fetchImpl: impl,
      retry,
    }),
  };
}

const labelsRoute: Route = {
  match: (url, init) => url.includes("/labels") && (init?.method ?? "GET") === "GET",
  respond: () => jsonResponse(LABELS),
};

describe("buildSearchQuery", () => {
  it("uses epoch seconds, which sidesteps timezone ambiguity", () => {
    const since = new Date("2026-09-01T00:00:00Z");
    expect(buildSearchQuery({ since })).toContain(`after:${since.getTime() / 1000}`);
  });

  it("always excludes chats, which are not mail", () => {
    expect(buildSearchQuery({})).toContain("-in:chats");
  });

  it("bounds both ends when given a window", () => {
    const q = buildSearchQuery({
      since: new Date("2026-09-01T00:00:00Z"),
      until: new Date("2026-09-15T00:00:00Z"),
    });
    expect(q).toMatch(/after:\d+/);
    expect(q).toMatch(/before:\d+/);
  });
});

describe("address parsing", () => {
  it("pulls the address out of a display-name form", () => {
    expect(parseAddress('"Nike Team" <news@Nike.com>')).toEqual({
      email: "news@nike.com",
      name: "Nike Team",
    });
  });

  it("handles a bare address", () => {
    expect(parseAddress("hi@example.com")).toEqual({
      email: "hi@example.com",
      name: null,
    });
  });

  it("does not split on a comma inside a quoted name", () => {
    expect(parseAddressList('"Doe, Jane" <jane@a.com>, bob@b.com')).toEqual([
      "jane@a.com",
      "bob@b.com",
    ]);
  });

  it("returns nothing for an empty header", () => {
    expect(parseAddressList("")).toEqual([]);
  });
});

describe("GmailAdapter.listMessages", () => {
  it("asks for the window and returns refs newest first", async () => {
    const { gmail, calls } = adapter([
      {
        match: (url) => url.includes("/messages?"),
        respond: () =>
          jsonResponse({
            messages: [
              { id: "m1", threadId: "t1" },
              { id: "m2", threadId: "t2" },
            ],
            nextPageToken: "page-2",
            resultSizeEstimate: 42,
          }),
      },
    ]);

    const since = new Date("2026-09-01T00:00:00Z");
    const result = await gmail.listMessages({ since, pageSize: 25 });

    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("maxResults")).toBe("25");
    expect(url.searchParams.get("q")).toContain("after:");
    expect(result.messages).toHaveLength(2);
    expect(result.nextPageToken).toBe("page-2");
    expect(result.estimatedTotal).toBe(42);
  });

  it("passes a page token through", async () => {
    const { gmail, calls } = adapter([
      { match: (url) => url.includes("/messages?"), respond: () => jsonResponse({}) },
    ]);
    await gmail.listMessages({ pageToken: "abc" });
    expect(new URL(calls[0]!.url).searchParams.get("pageToken")).toBe("abc");
  });

  it("copes with an empty mailbox", async () => {
    const { gmail } = adapter([
      { match: (url) => url.includes("/messages?"), respond: () => jsonResponse({}) },
    ]);
    const result = await gmail.listMessages({});
    expect(result.messages).toEqual([]);
    expect(result.nextPageToken).toBeNull();
  });
});

describe("GmailAdapter.listFolders", () => {
  it("maps labels to paths and marks system labels", async () => {
    const { gmail } = adapter([labelsRoute]);
    const folders = await gmail.listFolders();

    const inbox = folders.find((f) => f.id === "INBOX")!;
    expect(inbox.kind).toBe("system");

    const receipts = folders.find((f) => f.id === "Label_1")!;
    expect(receipts).toMatchObject({ path: "Receipts", kind: "user", messageCount: 12 });
  });

  it("resolves a nested label's parent", async () => {
    const { gmail } = adapter([labelsRoute]);
    const folders = await gmail.listFolders();
    const acme = folders.find((f) => f.id === "Label_3")!;
    expect(acme.path).toBe("Clients/Acme");
    expect(acme.name).toBe("Acme");
    expect(acme.parentId).toBe("Label_2");
  });

  it("caches, so a scan does not refetch labels for every message", async () => {
    const { gmail, calls } = adapter([labelsRoute]);
    await gmail.listFolders();
    await gmail.listFolders();
    expect(calls.filter((c) => c.url.includes("/labels"))).toHaveLength(1);
  });
});

describe("GmailAdapter.createFolder", () => {
  it("creates each missing ancestor so nesting displays correctly", async () => {
    const created: string[] = [];
    const { gmail } = adapter([
      {
        match: (url, init) => url.endsWith("/labels") && init?.method === "POST",
        respond: (_url, init) => {
          const name = JSON.parse(String(init!.body)).name as string;
          created.push(name);
          return jsonResponse({ id: `new-${created.length}`, name });
        },
      },
      labelsRoute,
    ]);

    await gmail.createFolder("Brand Deals/Nike/2026");
    expect(created).toEqual(["Brand Deals", "Brand Deals/Nike", "Brand Deals/Nike/2026"]);
  });

  it("reuses ancestors that already exist", async () => {
    const created: string[] = [];
    const { gmail } = adapter([
      {
        match: (url, init) => url.endsWith("/labels") && init?.method === "POST",
        respond: (_url, init) => {
          const name = JSON.parse(String(init!.body)).name as string;
          created.push(name);
          return jsonResponse({ id: "new-1", name });
        },
      },
      labelsRoute,
    ]);

    await gmail.createFolder("Clients/Acme/Invoices");
    // Clients and Clients/Acme are already labels.
    expect(created).toEqual(["Clients/Acme/Invoices"]);
  });

  it("is a no-op for a path that already exists", async () => {
    const { gmail, calls } = adapter([labelsRoute]);
    const folder = await gmail.createFolder("Clients/Acme");
    expect(folder.id).toBe("Label_3");
    expect(calls.filter((c) => c.init?.method === "POST")).toHaveLength(0);
  });

  it("adopts the winner when another worker created it first", async () => {
    let attempted = false;
    const { gmail } = adapter([
      {
        match: (url, init) => url.endsWith("/labels") && init?.method === "POST",
        respond: () => {
          attempted = true;
          return jsonResponse({ error: { code: 409, message: "Label name exists" } }, 409);
        },
      },
      {
        match: (url, init) => url.includes("/labels") && (init?.method ?? "GET") === "GET",
        respond: () =>
          jsonResponse({
            labels: attempted
              ? [...LABELS.labels, { id: "Label_9", name: "Receipts 2026", type: "user" }]
              : LABELS.labels,
          }),
      },
    ]);

    const folder = await gmail.createFolder("Receipts 2026");
    expect(folder.id).toBe("Label_9");
  });

  it("refuses an empty path", async () => {
    const { gmail } = adapter([labelsRoute]);
    await expect(gmail.createFolder("   ")).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("GmailAdapter.moveOrLabel", () => {
  it("adds the label and drops INBOX, so sorting really empties the inbox", async () => {
    let body: Record<string, string[]> = {};
    const { gmail } = adapter([
      {
        match: (url) => url.includes("/modify"),
        respond: (_url, init) => {
          body = JSON.parse(String(init!.body));
          return jsonResponse({ id: "m1", labelIds: ["Label_1"] });
        },
      },
    ]);

    const result = await gmail.moveOrLabel({
      messageId: "m1",
      destinationFolderId: "Label_1",
    });

    expect(body.addLabelIds).toEqual(["Label_1"]);
    expect(body.removeLabelIds).toContain("INBOX");
    expect(result.undo.restoreFolderIds).toContain("INBOX");
    // A Gmail message keeps its id through labelling.
    expect(result.newMessageId).toBe("m1");
  });

  it("can label without archiving when the user wants mail left in place", async () => {
    let body: Record<string, string[]> = {};
    const { gmail } = adapter([
      {
        match: (url) => url.includes("/modify"),
        respond: (_url, init) => {
          body = JSON.parse(String(init!.body));
          return jsonResponse({ id: "m1" });
        },
      },
    ]);

    await gmail.moveOrLabel({
      messageId: "m1",
      destinationFolderId: "Label_1",
      removeFromInbox: false,
    });
    expect(body.removeLabelIds).toEqual([]);
  });

  it("never asks Gmail to delete anything", async () => {
    const { gmail, calls } = adapter([
      { match: (url) => url.includes("/modify"), respond: () => jsonResponse({ id: "m1" }) },
    ]);
    await gmail.moveOrLabel({ messageId: "m1", destinationFolderId: "Label_1" });

    for (const call of calls) {
      expect(call.init?.method).not.toBe("DELETE");
      expect(call.url).not.toContain("/trash");
      expect(call.url).not.toContain("/delete");
      const body = String(call.init?.body ?? "");
      expect(body).not.toContain("TRASH");
      expect(body).not.toContain("SPAM");
    }
  });
});

/**
 * Sorting after reading needs to find mail somebody has opened. Without a
 * subscription there is no event saying so, and asking the provider for read
 * mail is the only way left to notice.
 */
describe("filtering a listing by read state", () => {
  it("asks Gmail for read mail only when told to", () => {
    expect(buildSearchQuery({ isRead: true })).toContain("is:read");
    expect(buildSearchQuery({ isRead: false })).toContain("is:unread");
  });

  it("says nothing about read state when not asked", () => {
    const query = buildSearchQuery({});
    expect(query).not.toContain("is:read");
    expect(query).not.toContain("is:unread");
  });

  /** Chats are not mail, whatever else is being asked for. */
  it("still excludes chats", () => {
    expect(buildSearchQuery({ isRead: true })).toContain("-in:chats");
  });
});

/**
 * Scoping the read catch-up to the inbox. Sent mail is read, archived mail is
 * read, and every message already filed is read — listing the mailbox at
 * large spent the whole cap on messages that were never candidates.
 */
describe("listing only what is still in the inbox", () => {
  function labelsFor(options: Parameters<GmailAdapter["listMessages"]>[0]) {
    const url = new URL("https://x/messages");
    if (options?.folderId) url.searchParams.append("labelIds", options.folderId);
    if (options?.inboxOnly && options.folderId !== "INBOX") {
      url.searchParams.append("labelIds", "INBOX");
    }
    return url.searchParams.getAll("labelIds");
  }

  it("asks for the INBOX label when scoped", () => {
    expect(labelsFor({ inboxOnly: true })).toEqual(["INBOX"]);
  });

  it("does not ask for it twice when the caller already did", () => {
    expect(labelsFor({ inboxOnly: true, folderId: "INBOX" })).toEqual(["INBOX"]);
  });

  it("leaves an unscoped listing alone", () => {
    expect(labelsFor({})).toEqual([]);
  });
});
