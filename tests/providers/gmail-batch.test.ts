import { describe, expect, it, vi } from "vitest";
import { GmailAdapter, parseBatchResponse } from "@/lib/providers/gmail";
import { DEFAULT_RETRY } from "@/lib/providers/http";

const retry = { ...DEFAULT_RETRY, maxAttempts: 2, sleep: async () => {}, jitter: () => 1 };
const CRLF = "\r\n";

function multipart(parts: Array<{ status: number; body: unknown }>, boundary = "batch_x") {
  const body =
    parts
      .map(
        (part) =>
          `--${boundary}${CRLF}` +
          `Content-Type: application/http${CRLF}${CRLF}` +
          `HTTP/1.1 ${part.status} OK${CRLF}` +
          `Content-Type: application/json${CRLF}${CRLF}` +
          `${JSON.stringify(part.body)}${CRLF}${CRLF}`,
      )
      .join("") + `--${boundary}--`;

  return new Response(body, {
    status: 200,
    headers: { "Content-Type": `multipart/mixed; boundary=${boundary}` },
  });
}

const LABELS = {
  labels: [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "UNREAD", name: "UNREAD", type: "system" },
    { id: "Label_1", name: "Receipts", type: "user" },
  ],
};

function message(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    threadId: `thread-${id}`,
    labelIds: ["INBOX", "UNREAD"],
    internalDate: "1789000000000",
    payload: {
      headers: [
        { name: "From", value: '"Nike Team" <news@nike.com>' },
        { name: "To", value: "me@example.com" },
        { name: "Subject", value: "Your order shipped" },
        { name: "List-Id", value: "<news.nike.com>" },
      ],
    },
    ...overrides,
  };
}

function build(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }) as unknown as typeof fetch;

  return {
    calls,
    gmail: new GmailAdapter({
      mailboxId: `mb-${Math.random()}`,
      getAccessToken: async () => "token",
      fetchImpl: impl,
      retry,
    }),
  };
}

describe("parseBatchResponse", () => {
  it("extracts every successful sub-response", async () => {
    const response = multipart([
      { status: 200, body: message("m1") },
      { status: 200, body: message("m2") },
    ]);
    const parsed = parseBatchResponse(await response.text(), response.headers);
    expect(parsed.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("skips a sub-response that failed, so one deletion cannot sink the chunk", async () => {
    const response = multipart([
      { status: 200, body: message("m1") },
      { status: 404, body: { error: { message: "Not Found" } } },
      { status: 200, body: message("m3") },
    ]);
    const text = await response.text();
    const parsed = parseBatchResponse(text, response.headers);
    expect(parsed.map((m) => m.id)).toEqual(["m1", "m3"]);
  });

  it("throws when the boundary header is missing", () => {
    expect(() => parseBatchResponse("body", new Headers())).toThrowError(
      /multipart boundary/,
    );
  });

  it("tolerates a quoted boundary", async () => {
    const response = new Response(
      `--bx${CRLF}Content-Type: application/http${CRLF}${CRLF}HTTP/1.1 200 OK${CRLF}${CRLF}` +
        `${JSON.stringify(message("m9"))}${CRLF}--bx--`,
      { headers: { "Content-Type": 'multipart/mixed; boundary="bx"' } },
    );
    const parsed = parseBatchResponse(await response.text(), response.headers);
    expect(parsed.map((m) => m.id)).toEqual(["m9"]);
  });
});

describe("GmailAdapter.getMessageMetadata", () => {
  it("returns metadata and never a body", async () => {
    const { gmail, calls } = build((url) => {
      if (url.includes("/batch/")) return multipart([{ status: 200, body: message("m1") }]);
      if (url.includes("/labels")) {
        return new Response(JSON.stringify(LABELS), {
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { headers: { "Content-Type": "application/json" } });
    });

    const [meta] = await gmail.getMessageMetadata(["m1"]);

    expect(meta).toMatchObject({
      id: "m1",
      threadId: "thread-m1",
      subject: "Your order shipped",
      isUnread: true,
      listId: "<news.nike.com>",
    });
    expect(meta!.from).toEqual({ email: "news@nike.com", name: "Nike Team" });
    expect(meta!.to).toEqual(["me@example.com"]);
    expect(meta!.receivedAt.getTime()).toBe(1789000000000);
    expect(meta).not.toHaveProperty("body");
    expect(meta).not.toHaveProperty("snippet");

    // format=metadata is what guarantees Gmail sends no body at all.
    const batchCall = calls.find((c) => c.url.includes("/batch/"))!;
    expect(String(batchCall.init!.body)).toContain("format=metadata");
  });

  it("resolves label ids to readable paths", async () => {
    const { gmail } = build((url) => {
      if (url.includes("/batch/")) {
        return multipart([
          { status: 200, body: message("m1", { labelIds: ["Label_1", "INBOX"] }) },
        ]);
      }
      return new Response(JSON.stringify(LABELS), {
        headers: { "Content-Type": "application/json" },
      });
    });

    const [meta] = await gmail.getMessageMetadata(["m1"]);
    expect(meta!.folderPaths).toContain("Receipts");
    expect(meta!.folderPaths).toContain("INBOX");
  });

  it("chunks large id lists instead of firing one request per message", async () => {
    let batches = 0;
    const { gmail } = build((url) => {
      if (url.includes("/batch/")) {
        batches++;
        return multipart([{ status: 200, body: message(`m${batches}`) }]);
      }
      return new Response(JSON.stringify(LABELS), {
        headers: { "Content-Type": "application/json" },
      });
    });

    await gmail.getMessageMetadata(Array.from({ length: 120 }, (_, i) => `m${i}`));
    // 120 ids at 25 per batch. The batch size is set by quota, not by Gmail's
    // 100-sub-request cap: 25 gets x 5 units stays under the per-second budget.
    expect(batches).toBe(5);
  });

  it("does nothing for an empty list", async () => {
    const { gmail, calls } = build(() => new Response("{}"));
    await expect(gmail.getMessageMetadata([])).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("GmailAdapter.deltaSync", () => {
  const historyPage = (overrides: Record<string, unknown> = {}) => ({
    history: [
      { id: "1", messagesAdded: [{ message: { id: "new1", threadId: "t1", labelIds: ["INBOX"] } }] },
      {
        id: "2",
        labelsAdded: [
          { message: { id: "moved1", threadId: "t2", labelIds: ["Label_1"] }, labelIds: ["Label_1"] },
        ],
      },
    ],
    historyId: "9999",
    ...overrides,
  });

  it("reports arrivals and user moves, and advances the cursor", async () => {
    const { gmail } = build(() =>
      new Response(JSON.stringify(historyPage()), {
        headers: { "Content-Type": "application/json" },
      }),
    );

    const result = await gmail.deltaSync({ kind: "gmail", historyId: "100" });

    expect(result.expired).toBe(false);
    expect(result.cursor).toEqual({ kind: "gmail", historyId: "9999" });
    expect(result.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "new1", changeType: "created" }),
        expect.objectContaining({ messageId: "moved1", changeType: "moved" }),
      ]),
    );
  });

  it("reports an aged-out history id as expired rather than as no changes", async () => {
    const { gmail } = build(
      () =>
        new Response(
          JSON.stringify({ error: { code: 404, message: "Invalid startHistoryId" } }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
    );

    const result = await gmail.deltaSync({ kind: "gmail", historyId: "1" });
    expect(result.expired).toBe(true);
    expect(result.changes).toEqual([]);
  });

  it("treats a missing cursor as expired, forcing a re-list", async () => {
    const { gmail, calls } = build(() => new Response("{}"));
    const result = await gmail.deltaSync({ kind: "gmail", historyId: null });
    expect(result.expired).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("follows pagination", async () => {
    let page = 0;
    const { gmail } = build(() => {
      page++;
      const body =
        page === 1
          ? historyPage({ nextPageToken: "p2" })
          : {
              history: [
                { id: "3", messagesAdded: [{ message: { id: "new2", threadId: "t3", labelIds: [] } }] },
              ],
              historyId: "10000",
            };
      return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await gmail.deltaSync({ kind: "gmail", historyId: "100" });
    expect(page).toBe(2);
    expect(result.changes.map((c) => c.messageId)).toContain("new2");
    expect(result.cursor).toEqual({ kind: "gmail", historyId: "10000" });
  });
});

describe("GmailAdapter.subscribe", () => {
  it("registers a watch on the inbox and returns the starting history id", async () => {
    let body: Record<string, unknown> = {};
    const { gmail } = build((_url, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(
        JSON.stringify({ historyId: "555", expiration: String(Date.now() + 604800000) }),
        { headers: { "Content-Type": "application/json" } },
      );
    });

    const info = await gmail.subscribe({
      notificationUrl: "https://app.test/webhook",
      clientState: "secret",
      topicName: "projects/p/topics/t",
    });

    expect(body.topicName).toBe("projects/p/topics/t");
    expect(body.labelIds).toEqual(["INBOX"]);
    expect(info.cursor).toEqual({ kind: "gmail", historyId: "555" });
    expect(info.expiresAt).toBeInstanceOf(Date);
  });

  it("refuses to subscribe without a Pub/Sub topic", async () => {
    const { gmail } = build(() => new Response("{}"));
    await expect(
      gmail.subscribe({ notificationUrl: "https://app.test/webhook", clientState: "s" }),
    ).rejects.toThrowError(/Pub\/Sub topic/);
  });
});

describe("body preview :: opt-in only, never implicit", () => {
  const withSnippet = (id: string) => ({
    ...message(id),
    snippet: "Hi there, we would love to work with you on a campaign",
  });

  function buildWith(handler: (url: string) => Response) {
    return build(handler);
  }

  const routes = (url: string) => {
    if (url.includes("/batch/")) {
      return multipart([{ status: 200, body: withSnippet("m1") }]);
    }
    return new Response(JSON.stringify(LABELS), {
      headers: { "Content-Type": "application/json" },
    });
  };

  it("drops the snippet Gmail sends unless a caller asks for it", async () => {
    const { gmail } = buildWith(routes);
    const [meta] = await gmail.getMessageMetadata(["m1"]);
    // Gmail returns `snippet` whether we want it or not. The key must be absent.
    expect(meta).not.toHaveProperty("bodyPreview");
    expect(Object.values(meta!).join(" ")).not.toContain("campaign");
  });

  it("returns the preview when explicitly requested", async () => {
    const { gmail } = buildWith(routes);
    const [meta] = await gmail.getMessageMetadata(["m1"], {
      includeBodyPreview: true,
    });
    expect(meta!.bodyPreview).toContain("campaign");
  });

  it("caps the preview at 500 characters", async () => {
    const { gmail } = buildWith((url) => {
      if (url.includes("/batch/")) {
        return multipart([
          { status: 200, body: { ...message("m1"), snippet: "y".repeat(4000) } },
        ]);
      }
      return new Response(JSON.stringify(LABELS), {
        headers: { "Content-Type": "application/json" },
      });
    });
    const [meta] = await gmail.getMessageMetadata(["m1"], {
      includeBodyPreview: true,
    });
    expect(meta!.bodyPreview).toHaveLength(500);
  });
});
