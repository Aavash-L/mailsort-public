import { describe, expect, it, vi } from "vitest";
import {
  SCAN_MESSAGE_CAP,
  clusterByDomain,
  describeScan,
  scanMailbox,
} from "@/lib/onboarding/scan";
import { guessTemplate, TEMPLATES } from "@/lib/onboarding/templates";
import { toConditions } from "@/lib/onboarding/apply";
import type { MailAdapter, MessageMetadata } from "@/lib/providers/types";

function message(
  overrides: Partial<MessageMetadata> & { email: string },
): MessageMetadata {
  const { email, ...rest } = overrides;
  return {
    id: `m-${Math.random()}`,
    threadId: null,
    from: { email, name: null },
    to: ["me@example.com"],
    subject: "A subject",
    receivedAt: new Date("2026-09-05T10:00:00Z"),
    folderIds: ["INBOX"],
    folderPaths: ["INBOX"],
    listId: null,
    hasAttachments: false,
    isUnread: false,
    ...rest,
  };
}

function fakeAdapter(pages: Array<{ ids: string[]; next: string | null }>, metadata: MessageMetadata[]) {
  let call = 0;
  const listMessages = vi.fn(
    async (options?: { since?: Date; includeBodyPreview?: boolean }) => {
      void options;
      const page = pages[call++] ?? { ids: [], next: null };
      return {
        messages: page.ids.map((id) => ({ id, threadId: null })),
        nextPageToken: page.next,
        estimatedTotal: null,
      };
    },
  );
  const getMessageMetadata = vi.fn(
    async (ids: string[], options?: { includeBodyPreview?: boolean }) => {
      void options;
      return ids.map((id) => metadata.find((m) => m.id === id)!).filter(Boolean);
    },
  );
  const listFolders = vi.fn(async () => []);

  return {
    adapter: {
      listMessages,
      getMessageMetadata,
      listFolders,
    } as unknown as MailAdapter,
    listMessages,
    getMessageMetadata,
    listFolders,
  };
}

describe("clusterByDomain", () => {
  it("groups senders by domain, busiest first", () => {
    const clusters = clusterByDomain([
      message({ email: "a@nike.com" }),
      message({ email: "b@nike.com" }),
      message({ email: "c@nike.com" }),
      message({ email: "x@adidas.com" }),
    ]);

    expect(clusters[0]!.domain).toBe("nike.com");
    expect(clusters[0]!.count).toBe(3);
    expect(clusters[0]!.senders).toHaveLength(3);
    expect(clusters[1]!.domain).toBe("adidas.com");
  });

  it("counts repeats of the same address as one sender", () => {
    const clusters = clusterByDomain([
      message({ email: "news@nike.com" }),
      message({ email: "news@nike.com" }),
    ]);
    expect(clusters[0]!.senders).toEqual([
      { email: "news@nike.com", name: null, count: 2 },
    ]);
  });

  it("flags a domain whose mail mostly carries a list header", () => {
    const clusters = clusterByDomain([
      message({ email: "a@sub.com", listId: "<list.sub.com>" }),
      message({ email: "b@sub.com", listId: "<list.sub.com>" }),
      message({ email: "c@sub.com" }),
    ]);
    expect(clusters[0]!.isMailingList).toBe(true);
  });

  it("flags a domain that only ever sends from no-reply addresses", () => {
    const clusters = clusterByDomain([
      message({ email: "no-reply@bank.com" }),
      message({ email: "donotreply@bank.com" }),
    ]);
    expect(clusters[0]!.isAutomated).toBe(true);
  });

  it("does not call a human sender automated", () => {
    const clusters = clusterByDomain([
      message({ email: "sam@bank.com" }),
      message({ email: "no-reply@bank.com" }),
    ]);
    expect(clusters[0]!.isAutomated).toBe(false);
  });

  it("keeps only a few sample subjects, to bound token cost", () => {
    const clusters = clusterByDomain(
      Array.from({ length: 20 }, (_, i) =>
        message({ email: "a@x.com", subject: `Subject ${i}` }),
      ),
    );
    expect(clusters[0]!.sampleSubjects.length).toBeLessThanOrEqual(4);
  });

  it("survives a message with no usable sender", () => {
    expect(clusterByDomain([message({ email: "" })])).toEqual([]);
  });
});

describe("scanMailbox", () => {
  it("fetches metadata for ids the provider returned bare", async () => {
    const metadata = [message({ email: "a@x.com" }), message({ email: "b@y.com" })];
    metadata[0]!.id = "m1";
    metadata[1]!.id = "m2";
    const { adapter, getMessageMetadata } = fakeAdapter(
      [{ ids: ["m1", "m2"], next: null }],
      metadata,
    );

    const result = await scanMailbox(adapter);

    expect(getMessageMetadata).toHaveBeenCalledWith(["m1", "m2"]);
    expect(result.messagesScanned).toBe(2);
    expect(result.clusters).toHaveLength(2);
  });

  it("asks for a 14-day window by default", async () => {
    const { adapter, listMessages } = fakeAdapter([{ ids: [], next: null }], []);
    const now = new Date("2026-09-15T00:00:00Z");
    await scanMailbox(adapter, { now });

    const since = listMessages.mock.calls[0]![0]!.since!;
    const days = (now.getTime() - since.getTime()) / 86_400_000;
    expect(days).toBe(14);
  });

  it("never fetches a body preview during the scan", async () => {
    const { adapter, listMessages, getMessageMetadata } = fakeAdapter(
      [{ ids: ["m1"], next: null }],
      [{ ...message({ email: "a@x.com" }), id: "m1" }],
    );
    await scanMailbox(adapter);

    expect(listMessages.mock.calls[0]![0]!.includeBodyPreview).toBeUndefined();
    // Metadata is requested with no options at all.
    expect(getMessageMetadata.mock.calls[0]![1]).toBeUndefined();
  });

  it("stops at the cap and says the sample was truncated", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => `m${i}`);
    const metadata = ids.map((id) => ({ ...message({ email: "a@x.com" }), id }));
    const { adapter } = fakeAdapter(
      [
        { ids, next: "p2" },
        { ids, next: "p3" },
      ],
      metadata,
    );

    const result = await scanMailbox(adapter, { cap: 150 });

    // The fake returns 100 ids per page whatever we ask for, which is exactly
    // the case the cap has to survive.
    expect(result.messagesScanned).toBe(150);
    expect(result.truncated).toBe(true);
  });

  it("does not claim truncation when the mailbox simply ran out", async () => {
    const { adapter } = fakeAdapter(
      [{ ids: ["m1"], next: null }],
      [{ ...message({ email: "a@x.com" }), id: "m1" }],
    );
    const result = await scanMailbox(adapter);
    expect(result.truncated).toBe(false);
  });

  it("defaults to a 500 message ceiling", () => {
    expect(SCAN_MESSAGE_CAP).toBe(500);
  });
});

describe("describeScan", () => {
  const scan = {
    windowDays: 14,
    messagesScanned: 120,
    existingFolders: [],
    truncated: false,
    scannedAt: new Date().toISOString(),
    clusters: clusterByDomain([
      ...Array.from({ length: 10 }, () => message({ email: "a@nike.com", subject: "Order shipped" })),
      ...Array.from({ length: 3 }, () => message({ email: "b@adidas.com" })),
    ]),
  };

  it("leads with volume and reach", () => {
    const text = describeScan(scan);
    expect(text).toContain("120 messages");
    expect(text).toContain("14 days");
    expect(text).toContain("nike.com — 10 messages");
  });

  it("collapses the long tail instead of listing every one-off domain", () => {
    const many = {
      ...scan,
      clusters: clusterByDomain(
        Array.from({ length: 60 }, (_, i) => message({ email: `a@d${i}.com` })),
      ),
    };
    const text = describeScan(many, 10);
    expect(text).toMatch(/Plus 50 other domains/);
  });

  it("says when the sample was truncated, so the model does not over-read it", () => {
    expect(describeScan({ ...scan, truncated: true })).toContain("sampled");
  });
});

describe("guessTemplate", () => {
  it("spots a creator mailbox", () => {
    expect(guessTemplate(["youtube.com", "patreon.com", "gmail.com"])).toBe("creator");
  });

  it("spots a business mailbox", () => {
    expect(guessTemplate(["stripe.com", "slack.com", "quickbooks.com"])).toBe("business");
  });

  it("spots an accountant from a single strong signal", () => {
    expect(guessTemplate(["irs.gov", "gmail.com"])).toBe("accountant");
  });

  it("falls back to personal", () => {
    expect(guessTemplate(["gmail.com", "amazon.com"])).toBe("personal");
  });

  it("handles an empty mailbox", () => {
    expect(guessTemplate([])).toBe("personal");
  });
});

describe("templates", () => {
  it("ships the four starting points from the spec", () => {
    expect(Object.keys(TEMPLATES).sort()).toEqual([
      "accountant", "business", "creator", "personal",
    ]);
  });

  it("gives every template a review folder that is not a category", () => {
    for (const template of Object.values(TEMPLATES)) {
      expect(template.plan.review_folder).toBe("Review");
      expect(template.plan.folders.map((f) => f.path)).not.toContain("Review");
    }
  });

  it("describes every folder, so the preview is never blank", () => {
    for (const template of Object.values(TEMPLATES)) {
      for (const folder of template.plan.folders) {
        expect(folder.description.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("toConditions", () => {
  it("splits a comma-separated `in` value into a list", () => {
    const conditions = toConditions({
      name: "Sportswear",
      match: "any",
      conditions: [
        { field: "sender_domain", op: "in", value: "nike.com, adidas.com" },
      ],
      folder_path: "Brand Deals",
    });
    expect(conditions.conditions[0]!.value).toEqual(["nike.com", "adidas.com"]);
  });

  it("leaves other operators as plain strings", () => {
    const conditions = toConditions({
      name: "Nike",
      match: "all",
      conditions: [{ field: "sender_domain", op: "equals", value: "nike.com" }],
      folder_path: "Brand Deals",
    });
    expect(conditions.conditions[0]!.value).toBe("nike.com");
    expect(conditions.match).toBe("all");
  });
});

describe("existing folders", () => {
  /**
   * Proposing "Receipts" to someone who already keeps a "Receipts" label reads
   * as not having looked. The scan reads their folders so the model can
   * acknowledge them.
   */
  function adapterWithFolders(
    folders: Array<{ path: string; kind: "user" | "system"; messageCount: number | null }>,
  ) {
    return {
      listFolders: vi.fn(async () =>
        folders.map((f, i) => ({
          id: `f${i}`,
          name: f.path,
          path: f.path,
          parentId: null,
          kind: f.kind,
          messageCount: f.messageCount,
        })),
      ),
      listMessages: vi.fn(async () => ({
        messages: [],
        nextPageToken: null,
        estimatedTotal: 0,
      })),
      getMessageMetadata: vi.fn(async () => []),
    } as unknown as MailAdapter;
  }

  it("collects the folders the user made themselves", async () => {
    const result = await scanMailbox(
      adapterWithFolders([
        { path: "INBOX", kind: "system", messageCount: 900 },
        { path: "Notes", kind: "user", messageCount: 12 },
        { path: "Receipts", kind: "user", messageCount: 340 },
      ]),
    );

    expect(result.existingFolders.map((f) => f.path)).toEqual([
      "Receipts",
      "Notes",
    ]);
  });

  it("leaves system folders out — those are not the user's choices", async () => {
    const result = await scanMailbox(
      adapterWithFolders([{ path: "INBOX", kind: "system", messageCount: 900 }]),
    );
    expect(result.existingFolders).toEqual([]);
  });

  it("puts the busiest first, so the model weighs them properly", async () => {
    const result = await scanMailbox(
      adapterWithFolders([
        { path: "Quiet", kind: "user", messageCount: 1 },
        { path: "Busy", kind: "user", messageCount: 500 },
      ]),
    );
    expect(result.existingFolders[0]!.path).toBe("Busy");
  });

  it("tells the model about them, with counts", () => {
    const text = describeScan({
      windowDays: 14,
      messagesScanned: 10,
      truncated: false,
      scannedAt: new Date().toISOString(),
      clusters: [],
      existingFolders: [
        { path: "Receipts", messageCount: 340 },
        { path: "Notes", messageCount: null },
      ],
    });

    expect(text).toContain("already made for themselves");
    expect(text).toContain("Receipts (340 messages)");
    expect(text).toContain("Notes (empty)");
  });

  it("says so plainly when there are none", () => {
    const text = describeScan({
      windowDays: 14,
      messagesScanned: 10,
      truncated: false,
      scannedAt: new Date().toISOString(),
      clusters: [],
      existingFolders: [],
    });
    expect(text).toContain("no folders of their own");
  });
});
