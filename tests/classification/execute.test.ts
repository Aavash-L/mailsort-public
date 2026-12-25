import { describe, expect, it, beforeEach, vi } from "vitest";
import type { Mailbox } from "@/lib/db/types";
import type { ClassificationOutcome, ClassificationSubject } from "@/lib/classification/types";

/**
 * Filing a message and emptying the inbox are two different wishes, and until
 * `keep_in_inbox` they were the same action. Getting this backwards archives
 * mail somebody asked to keep in front of them, so it is worth pinning down.
 */

const moves: Array<Record<string, unknown>> = [];
/**
 * What `folders` holds for this mailbox — the labels that are ours. The same
 * rows answer both reads of the table, so they carry a full folder shape.
 */
let managedFolders: Array<Record<string, unknown>> = [];
let decisionRows: Array<Record<string, unknown>> = [];
/** The row the idempotency check finds, if any. */
let existingDecision: Record<string, unknown> | null = null;
/** Rows the folder upsert wrote, so a test can assert it reactivated one. */
const folderUpserts: Array<Record<string, unknown>> = [];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    // The decision and the usage count are written by one database function,
    // so the mock answers as that function does.
    rpc: async (_name: string, args: { p_decision?: { status?: string } }) => ({
      data: [
        {
          decision_id: "d1",
          counted: ["applied", "review", "skipped"].includes(
            args?.p_decision?.status ?? "",
          ),
        },
      ],
      error: null,
    }),
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        upsert: (row: Record<string, unknown>) => {
          if (table === "folders") folderUpserts.push(row);
          return builder;
        },
        async maybeSingle() {
          return {
            data: table === "email_decisions" ? existingDecision : null,
            error: null,
          };
        },
        async single() {
          return {
            // Echo what the upsert wrote, as the real table would, so a test
            // can tell a re-resolved folder from the one we started with.
            data:
              table === "folders"
                ? {
                    id: "f1",
                    path: "Receipts",
                    provider_folder_id: "Label_1",
                    kind: "managed",
                    ...(folderUpserts.at(-1) ?? {}),
                  }
                : { id: "d1" },
            error: null,
          };
        },
        async returns() {
          return {
            data: table === "folders" ? managedFolders : decisionRows,
            error: null,
          };
        },
      };
      return builder;
    },
  }),
}));

vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock("@/lib/classification/sender-cache", () => ({
  rememberSender: vi.fn(async () => {}),
}));

const adapter = {
  listFolders: async () => [],
  createFolder: async () => ({ id: "Label_1", name: "Receipts", path: "Receipts" }),
  moveOrLabel: async (params: Record<string, unknown>) => {
    moves.push(params);
    return {
      messageId: "m1",
      newMessageId: "m1",
      destinationFolderId: "Label_1",
      removedFolderIds: [],
      undo: { messageId: "m1", restoreFolderIds: [], restoreParentFolderId: null },
    };
  },
} as never;

const { executeDecision } = await import("@/lib/classification/execute");

function mailbox(over: Partial<Mailbox> = {}): Mailbox {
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
    ...over,
  };
}

const subject: ClassificationSubject = {
  messageId: "m1",
  threadId: "t1",
  senderEmail: "a@example.com",
  senderDomain: "example.com",
  senderName: null,
  subject: "Receipt",
  receivedAt: new Date("2026-09-05T00:00:00Z"),
  currentFolderIds: ["INBOX"],
  currentFolderPaths: ["INBOX"],
  listId: null,
  recipients: [],
  hasAttachments: false,
  bodyPreview: null,
};

const outcome: ClassificationOutcome = {
  messageId: "m1",
  folderPath: "Receipts",
  source: "ai",
  confidence: 0.95,
  reason: "looks like a receipt",
  createNewFolder: false,
  suggestedPath: null,
  needsReview: false,
  ruleId: null,
};

beforeEach(() => {
  moves.length = 0;
  folderUpserts.length = 0;
  decisionRows = [];
  managedFolders = [];
  existingDecision = null;
});

describe("keeping mail in the inbox", () => {
  it("archives out of the inbox by default", async () => {
    await executeDecision({ mailbox: mailbox(), adapter, subject, outcome });
    expect(moves[0].removeFromInbox).toBe(true);
  });

  /** The whole point: labelled, findable, and still sitting in the inbox. */
  it("leaves the message in the inbox when the mailbox asks for that", async () => {
    await executeDecision({
      mailbox: mailbox({ keep_in_inbox: true }),
      adapter,
      subject,
      outcome,
    });
    expect(moves[0].removeFromInbox).toBe(false);
    // It is still filed — the label goes on either way.
    expect(moves[0].destinationFolderId).toBe("Label_1");
  });

  it("touches nothing at all when the outcome has no folder", async () => {
    const result = await executeDecision({
      mailbox: mailbox(),
      adapter,
      subject,
      outcome: { ...outcome, folderPath: null },
    });

    expect(result.status).toBe("skipped");
    expect(moves).toEqual([]);
  });
});

/**
 * Finding 7 from the 16 September audit, as the behaviour that should hold.
 *
 * Every user-created Gmail label also has an id beginning "Label_", so
 * matching on the prefix took a person's own labels off their mail whenever
 * we filed it somewhere else. Nothing we did not create is ours to remove.
 */
describe("labels the user made themselves", () => {
  it("leaves an unrelated user label alone", async () => {
    await executeDecision({
      mailbox: mailbox({ keep_in_inbox: true }),
      adapter,
      subject: {
        ...subject,
        currentFolderIds: ["INBOX", "Label_customer_project", "STARRED"],
      },
      outcome,
    });

    expect(moves[0]!.removeFolderIds).toEqual([]);
    // Still filed, still in the inbox — only the destruction is gone.
    expect(moves[0]!.destinationFolderId).toBe("Label_1");
    expect(moves[0]!.removeFromInbox).toBe(false);
  });

  /**
   * The other half, or the test above would pass just as well against code
   * that removed nothing at all.
   */
  it("still takes off a label of ours that no longer applies", async () => {
    managedFolders = [
      { id: "f0", path: "Old", provider_folder_id: "Label_old", kind: "managed" },
      { id: "f1", path: "Receipts", provider_folder_id: "Label_1", kind: "managed" },
    ];

    await executeDecision({
      mailbox: mailbox(),
      adapter,
      subject: {
        ...subject,
        currentFolderIds: ["INBOX", "Label_old", "Label_customer_project"],
      },
      outcome,
    });

    expect(moves[0]!.removeFolderIds).toEqual(["Label_old"]);
  });
});

/**
 * A real user deleted her Gmail labels, remade some by hand, and every
 * attempt to file into the old ones failed with "labelId not found" — three
 * in one afternoon, on repeat, because the id we had recorded was dead and
 * nothing ever re-resolved it.
 */
describe("filing into a folder that was deleted in the mail client", () => {
  const deadLabel = {
    id: "f-old",
    path: "Receipts",
    provider_folder_id: "Label_dead",
    kind: "managed",
    is_active: false,
  };

  it("does not reuse the id of a folder reconciliation has retired", async () => {
    managedFolders = [deadLabel];

    await executeDecision({ mailbox: mailbox(), adapter, subject, outcome });

    // Resolved afresh through the adapter rather than trusting the dead id.
    expect(moves[0].destinationFolderId).toBe("Label_1");
  });

  /** And the row comes back to life, or every message would re-resolve. */
  it("marks the folder active again once it exists", async () => {
    managedFolders = [deadLabel];

    await executeDecision({ mailbox: mailbox(), adapter, subject, outcome });

    expect(folderUpserts.at(-1)?.is_active).toBe(true);
  });

  it("recovers when the label disappears between reconciling and moving", async () => {
    // Active as far as we know: the deletion happened moments ago.
    managedFolders = [{ ...deadLabel, is_active: true }];

    let attempts = 0;
    const flaky = {
      ...(adapter as Record<string, unknown>),
      listFolders: async () => [],
      createFolder: async () => ({
        id: "Label_new", name: "Receipts", path: "Receipts",
      }),
      moveOrLabel: async (params: Record<string, unknown>) => {
        attempts++;
        if (params.destinationFolderId === "Label_dead") {
          const { ProviderError } = await import("@/lib/providers/errors");
          throw new ProviderError("not_found", "labelId not found", { status: 400 });
        }
        moves.push(params);
        return {
          messageId: "m1", newMessageId: "m1",
          destinationFolderId: params.destinationFolderId,
          removedFolderIds: [],
          undo: { messageId: "m1", restoreFolderIds: [], restoreParentFolderId: null },
        };
      },
    } as never;

    const result = await executeDecision({
      mailbox: mailbox(), adapter: flaky, subject, outcome,
    });

    expect(result.status).toBe("applied");
    expect(attempts).toBe(2);
    expect(moves[0].destinationFolderId).toBe("Label_new");
  });

  /** Once only. A second failure is a real one and belongs in the feed. */
  it("gives up after one retry rather than looping", async () => {
    managedFolders = [{ ...deadLabel, is_active: true }];

    let attempts = 0;
    const broken = {
      ...(adapter as Record<string, unknown>),
      listFolders: async () => [],
      createFolder: async () => ({
        id: "Label_dead", name: "Receipts", path: "Receipts",
      }),
      moveOrLabel: async () => {
        attempts++;
        const { ProviderError } = await import("@/lib/providers/errors");
        throw new ProviderError("not_found", "labelId not found", { status: 400 });
      },
    } as never;

    const result = await executeDecision({
      mailbox: mailbox(), adapter: broken, subject, outcome,
    });

    expect(result.status).toBe("failed");
    expect(attempts).toBe(2);
  });
});

/**
 * "Sort my inbox now" has to be able to change its mind about mail an
 * earlier pass left alone — that is the entire reason somebody presses it
 * after making a folder. Mail already filed stays where it is.
 */
describe("reconsidering a message on a re-sort", () => {
  it("leaves a settled decision alone by default", async () => {
    existingDecision = { id: "d-old", status: "skipped", to_folder_path: null };

    const result = await executeDecision({
      mailbox: mailbox(), adapter, subject, outcome,
    });

    expect(result.status).toBe("duplicate");
    expect(moves).toEqual([]);
  });

  it("reopens one that was skipped when asked to", async () => {
    existingDecision = { id: "d-old", status: "skipped", to_folder_path: null };

    const result = await executeDecision({
      mailbox: mailbox(), adapter, subject, outcome, reconsiderSkipped: true,
    });

    expect(result.status).toBe("applied");
    expect(moves).toHaveLength(1);
  });

  it("never re-files mail it has already filed", async () => {
    existingDecision = { id: "d-old", status: "applied", to_folder_path: "Receipts" };

    const result = await executeDecision({
      mailbox: mailbox(), adapter, subject, outcome, reconsiderSkipped: true,
    });

    expect(result.status).toBe("duplicate");
    expect(moves).toEqual([]);
  });

  /** Review is a decision the person has seen; moving it would undercut them. */
  it("never reopens something waiting in review", async () => {
    existingDecision = { id: "d-old", status: "review", to_folder_path: "Receipts" };

    const result = await executeDecision({
      mailbox: mailbox(), adapter, subject, outcome, reconsiderSkipped: true,
    });

    expect(result.status).toBe("duplicate");
  });
});
