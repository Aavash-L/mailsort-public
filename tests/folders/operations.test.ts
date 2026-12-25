import { describe, expect, it, beforeEach, vi } from "vitest";
import type { Folder, Mailbox } from "@/lib/db/types";

/**
 * Renaming and removing folders from the chat box. The invariant worth the
 * test harness is the one users assume the other way round: removing a folder
 * must never lose a message.
 */

interface Row {
  [key: string]: unknown;
}

const tables: Record<string, Row[]> = { folders: [], rules: [] };

/** Enough of postgrest to exercise the real queries this module writes. */
function builderFor(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let mode: "select" | "update" | "delete" = "select";
  let patch: Row = {};

  const matching = () => tables[table].filter((row) => filters.every((f) => f(row)));

  const run = () => {
    if (mode === "update") {
      for (const row of matching()) Object.assign(row, patch);
    } else if (mode === "delete") {
      const doomed = new Set(matching());
      tables[table] = tables[table].filter((row) => !doomed.has(row));
    }
    return { data: read(matching()), error: null };
  };

  // Postgrest hands back deserialized copies. Returning the live rows instead
  // would let a later update silently rewrite a caller's earlier snapshot.
  const read = (rows: Row[]) => rows.map((row) => structuredClone(row));

  const builder = {
    select: () => builder,
    eq(column: string, value: unknown) {
      filters.push((row) => row[column] === value);
      return builder;
    },
    like(column: string, pattern: string) {
      const source = pattern
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/%/g, ".*");
      const re = new RegExp(`^${source}$`);
      filters.push((row) => re.test(String(row[column])));
      return builder;
    },
    /** Only the JSON-arrow form this module uses: action->>folder_path. */
    filter(column: string, _op: string, value: unknown) {
      const [field, key] = column.split("->>");
      filters.push(
        (row) => (row[field] as Record<string, unknown>)?.[key] === value,
      );
      return builder;
    },
    update(next: Row) {
      mode = "update";
      patch = next;
      return builder;
    },
    delete() {
      mode = "delete";
      return builder;
    },
    async maybeSingle() {
      return { data: read(matching())[0] ?? null, error: null };
    },
    async returns() {
      return run();
    },
    then(resolve: (value: unknown) => unknown) {
      return Promise.resolve(run()).then(resolve);
    },
  };
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: (table: string) => builderFor(table) }),
}));

vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => {}) }));

interface Move {
  messageId: string;
  destinationFolderId: string;
  removeFromInbox: boolean;
}

const moves: Move[] = [];
const calls: string[] = [];
let inbox = 0;
let estimatedTotal: number | null = null;

const adapter = {
  listFolders: async () => [{ id: "inbox-id", name: "Inbox", path: "Inbox" }],
  createFolder: async (path: string) => {
    calls.push(`create:${path}`);
    return { id: `pid-${path}`, name: path.split("/").pop()!, path };
  },
  renameFolder: async (id: string, path: string) => {
    calls.push(`rename:${id}->${path}`);
    return { id, name: path.split("/").pop()!, path };
  },
  deleteFolder: async (id: string) => {
    calls.push(`delete:${id}`);
  },
  listMessages: async () => {
    const page = inbox > 0 ? [{ id: `m${inbox--}` }] : [];
    return { messages: page, nextPageToken: null, estimatedTotal };
  },
  moveOrLabel: async (params: Move) => {
    calls.push(`move:${params.messageId}`);
    moves.push(params);
    return { messageId: params.messageId };
  },
};

vi.mock("@/lib/providers", () => ({ adapterForMailbox: () => adapter }));

const { removeFolder, renameFolder, MAX_MESSAGES_PER_EMPTY } = await import(
  "@/lib/folders/operations"
);

const mailbox = {
  id: "mb-1",
  org_id: "org-1",
  provider: "gmail",
} as unknown as Mailbox;

function folder(path: string, kind: Folder["kind"] = "managed"): Row {
  return {
    id: `f-${path}`,
    mailbox_id: "mb-1",
    org_id: "org-1",
    path,
    name: path.split("/").pop(),
    kind,
    provider_folder_id: `pid-${path}`,
    // Folders in the mailbox. A deleted one is inactive and no longer holds
    // its name against a rename, which has its own test.
    is_active: true,
  };
}

beforeEach(() => {
  tables.folders = [];
  tables.rules = [];
  moves.length = 0;
  calls.length = 0;
  inbox = 0;
  estimatedTotal = null;
});

const actorUserId = "u-1";

describe("renaming a folder", () => {
  it("carries its children and its rules along with it", async () => {
    tables.folders = [folder("Work"), folder("Work/Invoices")];
    tables.rules = [
      { id: "r1", mailbox_id: "mb-1", action: { type: "move", folder_path: "Work" } },
      {
        id: "r2",
        mailbox_id: "mb-1",
        action: { type: "move", folder_path: "Elsewhere" },
      },
    ];

    const result = await renameFolder({
      mailbox,
      folderId: "f-Work",
      newPath: "Clients",
      actorUserId,
    });

    expect(result.ok).toBe(true);
    expect(tables.folders.map((f) => f.path).sort()).toEqual([
      "Clients",
      "Clients/Invoices",
    ]);
    // The rule that pointed at the old path follows it; the other is untouched.
    expect(tables.rules[0].action).toMatchObject({ folder_path: "Clients" });
    expect(tables.rules[1].action).toMatchObject({ folder_path: "Elsewhere" });
  });

  it("refuses the provider's own folders and the review folder", async () => {
    tables.folders = [folder("Inbox", "system"), folder("Review", "review")];

    const system = await renameFolder({
      mailbox,
      folderId: "f-Inbox",
      newPath: "In",
      actorUserId,
    });
    const review = await renameFolder({
      mailbox,
      folderId: "f-Review",
      newPath: "Later",
      actorUserId,
    });

    expect(system.ok).toBe(false);
    expect(review.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("refuses a name another folder already has", async () => {
    tables.folders = [folder("Work"), folder("Clients")];

    const result = await renameFolder({
      mailbox,
      folderId: "f-Work",
      newPath: "clients",
      actorUserId,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("Clients");
    expect(calls).toEqual([]);
  });
});

describe("removing a folder", () => {
  it("moves every message out before the folder goes", async () => {
    tables.folders = [folder("Newsletters"), folder("Archive")];
    inbox = 3;

    const result = await removeFolder({
      mailbox,
      folderId: "f-Newsletters",
      moveMessagesTo: "Archive",
      actorUserId,
    });

    expect(result.ok).toBe(true);
    expect(result.movedMessages).toBe(3);
    // Order is the whole point: nothing is deleted while mail is still in it.
    expect(calls.indexOf("delete:pid-Newsletters")).toBeGreaterThan(
      calls.lastIndexOf("move:m1"),
    );
    expect(moves.every((m) => m.destinationFolderId === "pid-Archive")).toBe(true);
    expect(tables.folders.map((f) => f.path)).toEqual(["Archive"]);
  });

  it("sends mail back to the inbox when no destination is named", async () => {
    tables.folders = [folder("Newsletters")];
    inbox = 1;

    await removeFolder({ mailbox, folderId: "f-Newsletters", actorUserId });

    expect(moves[0].destinationFolderId).toBe("INBOX");
    // Sending mail to the inbox means leaving it there.
    expect(moves[0].removeFromInbox).toBe(false);
  });

  it("drops rules that pointed at it, and leaves the others", async () => {
    tables.folders = [folder("Newsletters")];
    tables.rules = [
      {
        id: "r1",
        mailbox_id: "mb-1",
        action: { type: "move", folder_path: "Newsletters" },
      },
      { id: "r2", mailbox_id: "mb-1", action: { type: "move", folder_path: "Work" } },
    ];

    await removeFolder({ mailbox, folderId: "f-Newsletters", actorUserId });

    expect(tables.rules.map((r) => r.id)).toEqual(["r2"]);
  });

  it("will not remove a folder that still has folders inside it", async () => {
    tables.folders = [folder("Work"), folder("Work/Invoices")];

    const result = await removeFolder({
      mailbox,
      folderId: "f-Work",
      actorUserId,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("Work/Invoices");
    expect(calls).toEqual([]);
  });

  it("refuses the review folder, which sorting depends on", async () => {
    tables.folders = [folder("Review", "review")];

    const result = await removeFolder({
      mailbox,
      folderId: "f-Review",
      actorUserId,
    });

    expect(result.ok).toBe(false);
    expect(tables.folders).toHaveLength(1);
  });

  it("leaves an oversized folder alone rather than half-emptying it", async () => {
    tables.folders = [folder("Newsletters")];
    inbox = 10;
    estimatedTotal = MAX_MESSAGES_PER_EMPTY + 1;

    const result = await removeFolder({
      mailbox,
      folderId: "f-Newsletters",
      actorUserId,
    });

    expect(result.ok).toBe(false);
    expect(moves).toEqual([]);
    expect(tables.folders).toHaveLength(1);
    expect(result.message).toContain(String(MAX_MESSAGES_PER_EMPTY));
  });
});
