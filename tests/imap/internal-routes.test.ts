import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNATURE_HEADER, signBody } from "@/lib/internal/signature";

/**
 * The poller's two ways into the Worker. Both must refuse anything unsigned,
 * and the changes route must do what a webhook does: queue, never classify.
 */

const SECRET = "p".repeat(40);
const MAILBOX = "33333333-3333-4333-8333-333333333333";

const sent: unknown[] = [];
const notified: string[] = [];
const rows = new Map<string, Record<string, unknown>>();

vi.mock("@/inngest/client", async () => {
  const actual = await vi.importActual<typeof import("@/inngest/client")>("@/inngest/client");
  return { ...actual, inngest: { send: vi.fn(async (payload: unknown) => void sent.push(payload)) } };
});

vi.mock("@/lib/mailboxes/notify", () => ({
  notifyNeedsReauth: vi.fn(async (id: string) => void notified.push(id)),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => {
      const filters: Record<string, unknown> = {};
      let patch: Record<string, unknown> | null = null;
      const builder = {
        select: () => builder,
        update: (values: Record<string, unknown>) => {
          patch = values;
          return builder;
        },
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          if (patch) {
            const row = rows.get(String(filters.id));
            if (row) Object.assign(row, patch);
            return Promise.resolve({ data: null, error: null });
          }
          return builder;
        },
        maybeSingle: async () => {
          const row = rows.get(String(filters.id));
          const matches = row && Object.entries(filters).every(([k, v]) => row[k] === v);
          return { data: matches ? row : null, error: null };
        },
      };
      return builder;
    },
  }),
}));

const { POST: changes } = await import("@/app/api/internal/imap/changes/route");
const { POST: reauth } = await import("@/app/api/internal/imap/reauth/route");

async function signed(path: string, payload: unknown, direction: "poller-to-app" | "app-to-poller" = "poller-to-app") {
  const body = JSON.stringify(payload);
  return new Request(`https://app.test.local${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [SIGNATURE_HEADER]: await signBody({ secret: SECRET, direction, body }),
    },
    body,
  });
}

beforeEach(() => {
  process.env.IMAP_SERVICE_URL = "https://imap-poller.test";
  process.env.IMAP_SERVICE_SECRET = SECRET;
  sent.length = 0;
  notified.length = 0;
  rows.clear();
  rows.set(MAILBOX, { id: MAILBOX, provider: "imap", status: "active", sort_enabled: true });
});

describe("POST /api/internal/imap/changes", () => {
  it("refuses unsigned calls and calls signed for the other direction", async () => {
    const unsigned = new Request("https://app.test.local/api/internal/imap/changes", {
      method: "POST",
      body: JSON.stringify({ mailboxId: MAILBOX, messageIds: ["1:1:INBOX"] }),
    });
    expect((await changes(unsigned)).status).toBe(401);
    const wrongWay = await signed("/api/internal/imap/changes", { mailboxId: MAILBOX, messageIds: ["1:1:INBOX"] }, "app-to-poller");
    expect((await changes(wrongWay)).status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("queues the ids for the sorter in batches of twenty", async () => {
    const ids = Array.from({ length: 45 }, (_, i) => `9:${i + 1}:INBOX`);
    const response = await changes(await signed("/api/internal/imap/changes", { mailboxId: MAILBOX, messageIds: [...ids, ids[0]] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ queued: 45 });
    const events = sent[0] as Array<{ name: string; data: { messageIds: string[]; source: string } }>;
    expect(events.map((e) => e.data.messageIds.length)).toEqual([20, 20, 5]);
    expect(events.every((e) => e.name === "mailsort/messages.sort" && e.data.source === "live")).toBe(true);
  });

  it("drops changes for a paused or non-IMAP mailbox", async () => {
    rows.get(MAILBOX)!.sort_enabled = false;
    const response = await changes(await signed("/api/internal/imap/changes", { mailboxId: MAILBOX, messageIds: ["1:1:INBOX"] }));
    expect(await response.json()).toMatchObject({ queued: 0 });
    rows.get(MAILBOX)!.sort_enabled = true;
    rows.get(MAILBOX)!.provider = "gmail";
    await changes(await signed("/api/internal/imap/changes", { mailboxId: MAILBOX, messageIds: ["1:1:INBOX"] }));
    expect(sent).toHaveLength(0);
  });
});

describe("POST /api/internal/imap/reauth", () => {
  it("pauses the mailbox and emails the owner once", async () => {
    await reauth(await signed("/api/internal/imap/reauth", { mailboxId: MAILBOX, reason: "wrong_password" }));
    expect(rows.get(MAILBOX)).toMatchObject({ status: "needs_reauth", sort_enabled: false });
    expect(String(rows.get(MAILBOX)!.last_error)).toMatch(/app password/);

    await reauth(await signed("/api/internal/imap/reauth", { mailboxId: MAILBOX, reason: "wrong_password" }));
    expect(notified).toEqual([MAILBOX]);
  });

  it("refuses unsigned calls", async () => {
    const request = new Request("https://app.test.local/api/internal/imap/reauth", {
      method: "POST",
      body: JSON.stringify({ mailboxId: MAILBOX, reason: "x" }),
    });
    expect((await reauth(request)).status).toBe(401);
    expect(rows.get(MAILBOX)!.status).toBe("active");
  });
});
