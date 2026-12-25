import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mailbox } from "@/lib/db/types";
import type { ListMessagesOptions, MailAdapter, MessageMetadata } from "@/lib/providers/types";
import { ProviderError } from "@/lib/providers/errors";

/**
 * "How many internships did I apply to today?" Three things have to hold:
 * "today" is the person's today, the window never reaches past what their
 * plan allows, and the answer can be checked against the mail it came from.
 */

vi.mock("server-only", () => ({}));

const database = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: database }));
vi.mock("@/lib/providers", () => ({
  adapterForMailbox: () => {
    throw new Error("tests pass their own adapter");
  },
}));
vi.mock("@/lib/billing/ai-ceiling", () => ({
  withSpendCeiling: async (_context: unknown, call: () => Promise<unknown>) => call(),
}));

const {
  answerMailQuestion,
  collectMail,
  describeMail,
  localDate,
  resolveRange,
  safeTimeZone,
  startOfLocalDay,
} = await import("@/lib/rules/mail-question");

const mailbox = { id: "mb-1", org_id: "org-1", provider: "gmail" } as unknown as Mailbox;

function message(id: string, at: string, over: Partial<MessageMetadata> = {}): MessageMetadata {
  return {
    id,
    threadId: null,
    from: { email: `${id}@example.com`, name: null },
    to: ["me@example.com"],
    subject: `Subject ${id}`,
    receivedAt: new Date(at),
    folderIds: ["INBOX"],
    folderPaths: ["INBOX"],
    listId: null,
    hasAttachments: false,
    isUnread: false,
    ...over,
  };
}

/** Gmail-shaped: bare ids from the list, metadata from a second call. */
function fakeAdapter(all: MessageMetadata[], pageSize = 2) {
  const listCalls: Array<Parameters<MailAdapter["listMessages"]>[0]> = [];
  const metadataCalls: Array<Parameters<MailAdapter["getMessageMetadata"]>[1]> = [];
  const adapter = {
    async listMessages(options: ListMessagesOptions = {}) {
      listCalls.push(options);
      const start = Number(options.pageToken ?? 0);
      const page = all.slice(start, start + Math.min(pageSize, options.pageSize ?? pageSize));
      const next = start + page.length;
      return {
        messages: page.map((m) => ({ id: m.id, threadId: null })),
        nextPageToken: next < all.length ? String(next) : null,
        estimatedTotal: all.length,
      };
    },
    async getMessageMetadata(ids: string[], options?: { includeBodyPreview?: boolean }) {
      metadataCalls.push(options);
      return all.filter((m) => ids.includes(m.id));
    },
  } as unknown as MailAdapter;
  return { adapter, listCalls, metadataCalls };
}

function fakeClient(output: { answer: string; items: Array<{ title: string; detail: string; maybe: boolean; source: string }> }) {
  const parse = vi.fn(async () => ({ parsed_output: output, usage: {} }));
  return { client: { messages: { parse } } as never, parse };
}

beforeEach(() => database.mockClear());

describe("dates", () => {
  it("means the person's today, not the server's", () => {
    // 02:00 UTC on 1 October is still 30 September in Toronto.
    const now = new Date("2026-10-01T02:00:00Z");
    expect(localDate(now, "America/Toronto")).toBe("2026-09-30");
    expect(localDate(now, "UTC")).toBe("2026-10-01");
  });

  it("finds local midnight, across a clock change too", () => {
    expect(startOfLocalDay("2026-09-30", "America/Toronto").toISOString()).toBe(
      "2026-09-30T04:00:00.000Z",
    );
    // The day the clocks go back: midnight is still daylight time.
    expect(startOfLocalDay("2026-11-01", "America/Toronto").toISOString()).toBe(
      "2026-11-01T04:00:00.000Z",
    );
    expect(startOfLocalDay("2026-11-02", "America/Toronto").toISOString()).toBe(
      "2026-11-02T05:00:00.000Z",
    );
    expect(startOfLocalDay("2026-09-30", "Asia/Kathmandu").toISOString()).toBe(
      "2026-09-29T18:15:00.000Z",
    );
  });

  it("falls back to UTC for a zone it does not know", () => {
    expect(safeTimeZone("Not/AZone")).toBe("UTC");
    expect(safeTimeZone(undefined)).toBe("UTC");
    expect(safeTimeZone("Europe/London")).toBe("Europe/London");
  });

  const now = new Date("2026-09-30T22:00:00Z");

  it("covers today from local midnight up to now", () => {
    const range = resolveRange({
      fromDate: "2026-09-30",
      toDate: "2026-09-30",
      timeZone: "America/Toronto",
      now,
      windowDays: 14,
    });
    expect(range.since.toISOString()).toBe("2026-09-30T04:00:00.000Z");
    expect(range.until).toEqual(now);
    expect(range.clamped).toBe(false);
    expect(range.empty).toBe(false);
  });

  /** Asking a question must not widen what Mailsort looks at. */
  it("never reaches past the plan's window", () => {
    const range = resolveRange({
      fromDate: "2026-08-01",
      toDate: "2026-09-30",
      timeZone: "UTC",
      now,
      windowDays: 7,
    });
    expect(range.since.getTime()).toBe(now.getTime() - 7 * 86_400_000);
    expect(range.clamped).toBe(true);
    expect(range.fromDate).toBe("2026-09-23");
  });

  it("is empty when everything asked about is outside the window", () => {
    const range = resolveRange({
      fromDate: "2026-06-01",
      toDate: "2026-06-02",
      timeZone: "UTC",
      now,
      windowDays: 14,
    });
    expect(range.empty).toBe(true);
  });

  it("does not trust the model's dates", () => {
    const range = resolveRange({
      fromDate: "yesterday",
      toDate: "2027-01-01",
      timeZone: "UTC",
      now,
      windowDays: 14,
    });
    expect(range.fromDate).toBe("2026-09-30");
    expect(range.toDate).toBe("2026-09-30");
    expect(range.until).toEqual(now);
  });
});

describe("collecting the mail", () => {
  const range = {
    since: new Date("2026-09-30T04:00:00Z"),
    until: new Date("2026-09-30T22:00:00Z"),
  };

  it("pages through, asks for the preview, and keeps only the range", async () => {
    const all = [
      message("a", "2026-09-30T20:00:00Z"),
      message("b", "2026-09-30T12:00:00Z"),
      message("c", "2026-09-30T03:00:00Z"), // before local midnight
      message("d", "2026-09-30T05:00:00Z"),
    ];
    const { adapter, listCalls, metadataCalls } = fakeAdapter(all);
    const result = await collectMail(adapter, range);

    expect(result.messages.map((m) => m.id)).toEqual(["a", "b", "d"]);
    expect(result.truncated).toBe(false);
    expect(listCalls[0]).toMatchObject({
      since: range.since,
      until: range.until,
      includeBodyPreview: true,
    });
    expect(metadataCalls.every((o) => o?.includeBodyPreview)).toBe(true);
  });

  it("stops at the cap and says it did", async () => {
    const all = Array.from({ length: 7 }, (_, i) =>
      message(`m${i}`, `2026-09-30T1${i}:00:00Z`),
    );
    const result = await collectMail(fakeAdapter(all, 3).adapter, range, 5);
    expect(result.messages).toHaveLength(5);
    expect(result.truncated).toBe(true);
  });

  it("answers from what arrived when the provider runs out of quota", async () => {
    const { adapter } = fakeAdapter([
      message("a", "2026-09-30T20:00:00Z"),
      message("b", "2026-09-30T19:00:00Z"),
      message("c", "2026-09-30T18:00:00Z"),
    ]);
    const list = adapter.listMessages.bind(adapter);
    let calls = 0;
    adapter.listMessages = async (options) => {
      if (++calls > 1) throw new ProviderError("rate_limited", "slow down");
      return list(options);
    };
    const result = await collectMail(adapter, range);
    expect(result.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(result.truncated).toBe(true);
  });
});

describe("describing the mail to the model", () => {
  it("gives sender, subject, folder and preview, in local time", () => {
    const text = describeMail(
      [
        message("a", "2026-09-30T14:05:00Z", {
          from: { email: "jobs@ramp.com", name: "Ramp Recruiting" },
          subject: "Thanks for applying to Ramp",
          folderPaths: ["INBOX", "Jobs"],
          bodyPreview: "We received your application for\n the Software Engineering Intern role",
        }),
      ],
      { timeZone: "America/Toronto", fromDate: "2026-09-30", toDate: "2026-09-30", truncated: false },
    );
    expect(text).toContain("[m1] 2026-09-30 10:05");
    expect(text).toContain("From: Ramp Recruiting <jobs@ramp.com>");
    expect(text).toContain("Subject: Thanks for applying to Ramp");
    expect(text).toContain("Folder: INBOX");
    expect(text).toContain("Preview: We received your application for the Software");
  });
});

describe("answering", () => {
  const now = new Date("2026-09-30T22:00:00Z");
  const mail = [
    message("x", "2026-09-30T20:00:00Z", {
      from: { email: "jobs@ramp.com", name: "Ramp" },
      subject: "Thanks for applying",
    }),
    message("y", "2026-09-30T15:00:00Z", { subject: "Lunch?" }),
    message("z", "2026-09-30T13:00:00Z", {
      from: { email: "no-reply@stripe.com", name: null },
      subject: "Application received",
    }),
  ];

  const ask = (client: never, windowDays = 14) =>
    answerMailQuestion(
      {
        mailbox,
        question: "How many internships did I apply to today?",
        fromDate: "2026-09-30",
        toDate: "2026-09-30",
        timeZone: "America/Toronto",
        windowDays,
      },
      { client, adapter: fakeAdapter(mail).adapter, now },
    );

  it("answers in one line, with the list and where each item came from", async () => {
    const { client, parse } = fakeClient({
      answer: "You applied to 2 internships today, plus 1 that might be.",
      items: [
        { title: "Meta", detail: "", maybe: true, source: "m2" },
        { title: "Ramp", detail: "Applied Scientist Intern", maybe: false, source: "m1" },
        { title: "Stripe", detail: "", maybe: false, source: "[m3]" },
        { title: "Ghost", detail: "", maybe: false, source: "m99" },
        { title: "  ", detail: "", maybe: false, source: "m1" },
      ],
    });
    const answer = await ask(client);

    expect(answer.text).toBe("You applied to 2 internships today, plus 1 that might be.");
    expect(answer.scanned).toBe(3);
    // Certain first; a blank title is dropped; a made-up id leaves it unsourced.
    expect(answer.items.map((i) => [i.title, i.maybe])).toEqual([
      ["Ramp", false],
      ["Stripe", false],
      ["Ghost", false],
      ["Meta", true],
    ]);
    expect(answer.items[0]).toMatchObject({
      detail: "Applied Scientist Intern",
      from: "Ramp",
      subject: "Thanks for applying",
    });
    expect(answer.items[1].from).toBe("no-reply@stripe.com");
    expect(answer.items[2]).toMatchObject({ from: null, subject: null });

    const request = (parse.mock.calls[0] as unknown as [{ system: Array<{ text: string }>; messages: unknown[] }])[0];
    expect(request.system[0].text).toContain("one short sentence");
    expect(request.system[1].text).toContain("Thanks for applying");
    expect(request.messages.at(-1)).toEqual({
      role: "user",
      content: "How many internships did I apply to today?",
    });
  });

  /** The mail is fetched for the question and dropped: nothing is written. */
  it("never touches the database", async () => {
    await ask(fakeClient({ answer: "None.", items: [] }).client);
    expect(database).not.toHaveBeenCalled();
  });

  it("says so without calling the model when the dates are out of reach", async () => {
    const { client, parse } = fakeClient({ answer: "unused", items: [] });
    const answer = await answerMailQuestion(
      {
        mailbox,
        question: "What did I get in June?",
        fromDate: "2026-06-01",
        toDate: "2026-06-30",
        timeZone: "UTC",
        windowDays: 14,
      },
      { client, adapter: fakeAdapter(mail).adapter, now },
    );
    expect(parse).not.toHaveBeenCalled();
    expect(answer.text).toContain("14 days");
    expect(answer.items).toEqual([]);
  });
});
