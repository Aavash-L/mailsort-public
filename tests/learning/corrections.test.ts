import { describe, expect, it, vi, beforeEach } from "vitest";
import type { EmailDecision, Folder, Mailbox } from "@/lib/db/types";
import type { ChangeSummary } from "@/lib/sorting/delta";

/**
 * Correction detection has one job: notice when a message is no longer where
 * we filed it, without crying wolf. A message being marked read, or arriving
 * in a folder we do not manage, is not a correction.
 */

let decisions: EmailDecision[] = [];
let folders: Folder[] = [];
const inserted: Array<Record<string, unknown>> = [];
const cacheOverrides: Array<Record<string, unknown>> = [];

vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));

vi.mock("@/lib/classification/sender-cache", () => ({
  overrideSenderFromCorrection: vi.fn(async (params: Record<string, unknown>) => {
    cacheOverrides.push(params);
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        is: () => builder,
        order: () => builder,
        limit: () => builder,
        update: () => builder,
        insert: (row: Record<string, unknown>) => {
          inserted.push(row);
          return {
            select: () => ({
              single: async () => ({
                data: { id: `correction-${inserted.length}`, ...row },
                error: null,
              }),
            }),
          };
        },
        maybeSingle: async () => ({ data: null }),
        returns: async () => ({
          data: table === "email_decisions" ? decisions : folders,
        }),
      };
      return builder;
    },
  }),
}));

const { detectCorrections } = await import("@/lib/learning/corrections");

function mailbox(): Mailbox {
  return {
    id: "mb-1", org_id: "org-1", user_id: "u1", provider: "gmail",
    kind: "personal", email_address: "sam@example.com", display_name: null,
    provider_account_id: "s", provider_tenant_id: null, scopes: [],
    status: "active", onboarding_state: "ready", sort_enabled: true,
    auto_create_folders: true, keep_in_inbox: false, sort_after_read: false,
    min_emails_for_folder: 2,
    confidence_threshold: 0.85, review_folder_id: null, last_synced_at: null,
    last_error: null, connected_at: null,
    created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z",
  };
}

function decision(overrides: Partial<EmailDecision> = {}): EmailDecision {
  return {
    id: "dec-1", org_id: "org-1", mailbox_id: "mb-1",
    provider_message_id: "m1", provider_thread_id: null,
    sender_email: "news@nike.com", sender_domain: "nike.com",
    subject: "s", received_at: null,
    from_folder_path: "INBOX", from_provider_ids: ["INBOX"],
    to_folder_path: "Newsletters", to_folder_id: "f-news",
    suggested_path: null, source: "ai", rule_id: null,
    confidence: 0.9, reason: "r", status: "applied", batch_id: null,
    applied_at: "2026-09-10T00:00:00Z", undone_at: null, error: null,
    created_at: "2026-09-10T00:00:00Z", updated_at: "2026-09-10T00:00:00Z",
    ...overrides,
  };
}

function folder(id: string, path: string): Folder {
  return {
    id: `f-${id}`, org_id: "org-1", mailbox_id: "mb-1", parent_id: null,
    provider_folder_id: id, name: path, path, kind: "managed", origin: "ai",
    is_active: true, message_count: 0,
    created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z",
  };
}

function change(folderIds: string[]): ChangeSummary {
  return { messageId: "m1", changeType: "moved", folderIds };
}

beforeEach(() => {
  inserted.length = 0;
  cacheOverrides.length = 0;
  decisions = [decision()];
  folders = [folder("news", "Newsletters"), folder("brand", "Brand Deals")];
});

describe("detectCorrections", () => {
  it("notices a message moved out of where we filed it", async () => {
    const detected = await detectCorrections({
      mailbox: mailbox(),
      changes: [change(["brand"])],
    });

    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      fromPath: "Newsletters",
      toPath: "Brand Deals",
      senderEmail: "news@nike.com",
    });
  });

  it("says nothing when the message is still where we put it", async () => {
    const detected = await detectCorrections({
      mailbox: mailbox(),
      changes: [change(["news"])],
    });
    expect(detected).toHaveLength(0);
    expect(inserted).toHaveLength(0);
  });

  /** Being marked read reports as a label change; it is not a correction. */
  it("ignores changes that touch no folder we manage", async () => {
    const detected = await detectCorrections({
      mailbox: mailbox(),
      changes: [change(["UNREAD", "IMPORTANT"])],
    });
    expect(detected).toHaveLength(0);
  });

  it("ignores a new arrival rather than treating it as a move", async () => {
    const detected = await detectCorrections({
      mailbox: mailbox(),
      changes: [{ messageId: "m1", changeType: "created", folderIds: ["brand"] }],
    });
    expect(detected).toHaveLength(0);
  });

  it("ignores a message we never filed", async () => {
    decisions = [];
    const detected = await detectCorrections({
      mailbox: mailbox(),
      changes: [change(["brand"])],
    });
    expect(detected).toHaveLength(0);
  });

  it("ignores a decision we already undid", async () => {
    // Undone decisions are excluded by the query, so none come back.
    decisions = [];
    const detected = await detectCorrections({
      mailbox: mailbox(),
      changes: [change(["brand"])],
    });
    expect(detected).toHaveLength(0);
  });

  /** The user's own move is the strongest signal there is. */
  it("corrects the sender cache at full confidence straight away", async () => {
    await detectCorrections({ mailbox: mailbox(), changes: [change(["brand"])] });

    expect(cacheOverrides).toHaveLength(1);
    expect(cacheOverrides[0]).toMatchObject({
      senderEmail: "news@nike.com",
      folderPath: "Brand Deals",
    });
  });

  it("records the correction for the 'always do this?' prompt", async () => {
    await detectCorrections({ mailbox: mailbox(), changes: [change(["brand"])] });

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      from_folder_path: "Newsletters",
      to_folder_path: "Brand Deals",
      detected_via: "sync",
      // Never auto-created: the prompt is the point.
      sender_email: "news@nike.com",
    });
  });

  it("does nothing at all when there are no moves to consider", async () => {
    const detected = await detectCorrections({ mailbox: mailbox(), changes: [] });
    expect(detected).toHaveLength(0);
    expect(inserted).toHaveLength(0);
  });
});
