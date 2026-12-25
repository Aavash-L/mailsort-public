import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Mailbox } from "@/lib/db/types";
import type { MessageMetadata } from "@/lib/providers/types";

/**
 * sortMessages is the single path every trigger uses — webhook, sweep and
 * backfill alike — so its accounting and its failure isolation are what keep
 * "live" and "catching up" behaving identically.
 */

let decided: Array<{ provider_message_id: string; status: string }> = [];
let metadata: MessageMetadata[] = [];
const executed: Array<{ id: string; status: string }> = [];
let executeBehaviour: (id: string) => { status: string } | Error = () => ({
  status: "applied",
});

/** Units held and released, so the tests can see what was charged for. */
const meter = { reserved: 0, released: 0, admit: true };

vi.mock("@/lib/billing/metering", async () => {
  const actual = await vi.importActual<typeof import("@/lib/billing/metering")>(
    "@/lib/billing/metering",
  );
  return {
    ...actual,
    reserveSortingUnit: vi.fn(async () => {
      if (!meter.admit) return false;
      meter.reserved++;
      return true;
    }),
    releaseSortingUnit: vi.fn(async () => {
      meter.released++;
    }),
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        update: () => builder,
        maybeSingle: async () => ({ data: null }),
        returns: async () => ({ data: table === "email_decisions" ? decided : [] }),
      };
      return builder;
    },
  }),
}));

vi.mock("@/lib/providers", () => ({
  adapterForMailbox: () => ({
    getMessageMetadata: vi.fn(async (ids: string[]) =>
      metadata.filter((m) => ids.includes(m.id)),
    ),
  }),
}));

vi.mock("@/lib/sorting/context", () => ({
  buildSortingContext: async () => ({
    mailboxId: "mb-1",
    orgId: "org-1",
    folderPaths: ["Receipts", "Review"],
    rules: [],
    confidenceThreshold: 0.85,
    autoCreateFolders: true,
    reviewFolderPath: "Review",
    approvedRoots: ["Receipts"],
  }),
}));

vi.mock("@/lib/classification/pipeline", () => ({
  classifyMessage: async (subject: { messageId: string }) => ({
    messageId: subject.messageId,
    folderPath: "Receipts",
    source: "ai",
    confidence: 0.95,
    reason: "test",
    createNewFolder: false,
    suggestedPath: null,
    needsReview: false,
    ruleId: null,
  }),
}));

vi.mock("@/lib/classification/classifier", () => ({
  classifyWithModel: vi.fn(),
}));

vi.mock("@/lib/classification/sender-cache", () => ({
  lookupSender: vi.fn(async () => null),
  recordCacheHit: vi.fn(),
  countSenderObservations: vi.fn(async () => 0),
}));

vi.mock("@/lib/classification/execute", () => ({
  executeDecision: vi.fn(async ({ subject }: { subject: { messageId: string } }) => {
    const outcome = executeBehaviour(subject.messageId);
    if (outcome instanceof Error) throw outcome;
    executed.push({ id: subject.messageId, status: outcome.status });
    return { status: outcome.status, decisionId: "d1", toFolderPath: "Receipts" };
  }),
}));

const { sortMessages } = await import("@/lib/sorting/sort");

function mailbox(): Mailbox {
  return {
    id: "mb-1", org_id: "org-1", user_id: "u1", provider: "gmail",
    kind: "personal", email_address: "sam@example.com", display_name: null,
    provider_account_id: "s", provider_tenant_id: null, scopes: [],
    status: "active", onboarding_state: "confirmed", sort_enabled: true,
    auto_create_folders: true, keep_in_inbox: false, sort_after_read: false,
    min_emails_for_folder: 2,
    confidence_threshold: 0.85, review_folder_id: null, last_synced_at: null,
    last_error: null, connected_at: null,
    created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z",
  };
}

function message(id: string): MessageMetadata {
  return {
    id, threadId: `t-${id}`,
    from: { email: "a@example.com", name: null },
    to: [], subject: "s", receivedAt: new Date(Date.now() - 86_400_000),
    folderIds: ["INBOX"], folderPaths: ["INBOX"], listId: null,
    hasAttachments: false, isUnread: true,
  };
}

beforeEach(() => {
  meter.reserved = 0;
  meter.released = 0;
  meter.admit = true;
  decided = [];
  executed.length = 0;
  metadata = ["m1", "m2", "m3"].map(message);
  executeBehaviour = () => ({ status: "applied" });
});

describe("sortMessages", () => {
  it("does nothing at all for an empty batch", async () => {
    const result = await sortMessages({ mailbox: mailbox(), messageIds: [] });
    expect(result.processed).toBe(0);
    expect(executed).toHaveLength(0);
  });

  it("sorts every message in the batch", async () => {
    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2", "m3"],
    });
    expect(result.processed).toBe(3);
    expect(result.sorted).toBe(3);
    expect(executed.map((e) => e.id)).toEqual(["m1", "m2", "m3"]);
  });

  /** Idempotency: a webhook and the sweep will race for the same message. */
  it("skips messages already decided, before any provider call", async () => {
    decided = [
      { provider_message_id: "m1", status: "applied" },
      { provider_message_id: "m2", status: "review" },
    ];

    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2", "m3"],
    });

    expect(result.duplicates).toBe(2);
    expect(executed.map((e) => e.id)).toEqual(["m3"]);
  });

  it("retries a message whose previous attempt failed", async () => {
    decided = [{ provider_message_id: "m1", status: "failed" }];
    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2"],
    });
    expect(result.duplicates).toBe(0);
    expect(executed.map((e) => e.id)).toEqual(["m1", "m2"]);
  });

  it("returns early when the whole batch is already settled", async () => {
    decided = ["m1", "m2", "m3"].map((id) => ({
      provider_message_id: id,
      status: "applied",
    }));
    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2", "m3"],
    });
    expect(result.duplicates).toBe(3);
    expect(result.processed).toBe(0);
    expect(executed).toHaveLength(0);
  });

  /** One bad message must not cost the other nineteen in the batch. */
  it("isolates a failure so the rest of the batch still sorts", async () => {
    executeBehaviour = (id) =>
      id === "m2" ? new Error("provider exploded") : { status: "applied" };

    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2", "m3"],
    });

    expect(result.processed).toBe(3);
    expect(result.sorted).toBe(2);
    expect(result.failed).toBe(1);
    expect(executed.map((e) => e.id)).toEqual(["m1", "m3"]);
  });

  it("counts reviews and skips apart from clean sorts", async () => {
    executeBehaviour = (id) => {
      if (id === "m1") return { status: "review" };
      if (id === "m2") return { status: "skipped" };
      return { status: "applied" };
    };

    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2", "m3"],
    });

    expect(result).toMatchObject({
      processed: 3, sorted: 1, needsReview: 1, skipped: 1, failed: 0,
    });
  });

  it("tolerates a message the provider no longer returns", async () => {
    // m2 was deleted between listing and fetching — normal, not an error.
    metadata = [message("m1"), message("m3")];
    const result = await sortMessages({
      mailbox: mailbox(),
      messageIds: ["m1", "m2", "m3"],
    });
    expect(result.processed).toBe(2);
    expect(result.failed).toBe(0);
  });

  describe("with sort-after-read on", () => {
    const readLater = () => ({ ...mailbox(), sort_after_read: true });

    /**
     * No decision row: that is what lets the change reported when the message
     * is opened bring it back here.
     */
    it("leaves unread mail alone, unrecorded and unbilled", async () => {
      const result = await sortMessages({ mailbox: readLater(), messageIds: ["m1", "m2"] });
      expect(executed).toHaveLength(0);
      expect(result).toMatchObject({ processed: 0, sorted: 0, held: 2 });
    });

    it("sorts the same message once it has been read", async () => {
      metadata = [{ ...message("m1"), isUnread: false }, message("m2")];
      const result = await sortMessages({ mailbox: readLater(), messageIds: ["m1", "m2"] });
      expect(executed.map((e) => e.id)).toEqual(["m1"]);
      expect(result).toMatchObject({ sorted: 1, held: 1 });
    });

    it("does not re-file mail the person moved out of the inbox", async () => {
      metadata = [{ ...message("m1"), isUnread: false, folderIds: ["Label_3"], folderPaths: ["Clients"] }];
      const result = await sortMessages({ mailbox: readLater(), messageIds: ["m1"] });
      expect(executed).toHaveLength(0);
      expect(result.held).toBe(1);
    });
  });

  it("never files mail older than the catch-up window", async () => {
    metadata = [{ ...message("m1"), receivedAt: new Date(Date.now() - 60 * 86_400_000) }, message("m2")];
    const result = await sortMessages({ mailbox: mailbox(), messageIds: ["m1", "m2"] });
    expect(executed.map((e) => e.id)).toEqual(["m2"]);
    expect(result.held).toBe(1);
  });
});

describe("what the customer is charged for", () => {
  it("holds a unit for each message before anything is classified or moved", async () => {
    await sortMessages({ mailbox: mailbox(), messageIds: ["m1", "m2", "m3"] });
    expect(meter.reserved).toBe(3);
    expect(meter.released).toBe(0);
  });

  it("hands the unit back for a message that failed", async () => {
    executeBehaviour = (id) =>
      id === "m2" ? new Error("provider exploded") : { status: "applied" };
    await sortMessages({ mailbox: mailbox(), messageIds: ["m1", "m2", "m3"] });
    expect(meter.reserved).toBe(3);
    expect(meter.released).toBe(1);
  });

  it("hands the unit back for a message that was already decided", async () => {
    executeBehaviour = (id) => (id === "m1" ? { status: "duplicate" } : { status: "applied" });
    await sortMessages({ mailbox: mailbox(), messageIds: ["m1", "m2"] });
    expect(meter.released).toBe(1);
  });

  it("stops the moment the allowance is spent, leaving the rest in the inbox", async () => {
    meter.admit = false;
    const result = await sortMessages({ mailbox: mailbox(), messageIds: ["m1", "m2"] });
    expect(result.quotaExhausted).toBe(true);
    // Nothing fetched, nothing classified, nothing moved.
    expect(executed).toHaveLength(0);
    expect(result.processed).toBe(0);
  });
});
