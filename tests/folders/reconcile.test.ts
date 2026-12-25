import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mailbox } from "@/lib/db/types";
import type { ProviderFolder } from "@/lib/providers/types";

/**
 * The mailbox is the source of truth for what folders exist. Before this,
 * our list only held folders the approved plan created — so a folder someone
 * already had, or made later in Outlook, was invisible to the classifier.
 *
 * The other half of the contract matters just as much: reconciliation must
 * never write to the mail account. Nothing of theirs is renamed, moved or
 * deleted, ever.
 */

interface Row {
  id: string;
  mailbox_id: string;
  provider_folder_id: string | null;
  name: string;
  path: string;
  kind: string;
  origin?: string;
  is_active: boolean;
  message_count: number;
}

let rows: Row[] = [];
let rules: Array<{
  id: string;
  name?: string;
  enabled?: boolean;
  action: { type: string; folder_path?: string };
}> = [];
const writes: string[] = [];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let patch: Record<string, unknown> | null = null;
      const builder = {
        select: () => builder,
        upsert: (values: Record<string, unknown>) => {
          writes.push(`insert ${values.path}`);
          rows.push({
            id: `new-${rows.length}`,
            mailbox_id: String(values.mailbox_id),
            provider_folder_id: (values.provider_folder_id as string) ?? null,
            name: String(values.name),
            path: String(values.path),
            kind: String(values.kind),
            origin: String(values.origin),
            is_active: values.is_active !== false,
            message_count: Number(values.message_count ?? 0),
          });
          return Promise.resolve({ error: null });
        },
        update: (values: Record<string, unknown>) => {
          patch = values;
          return builder;
        },
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          if (patch) {
            if (table === "folders") {
              const row = rows.find((r) => r.id === value);
              if (row) {
                writes.push(`update ${row.path} -> ${JSON.stringify(patch)}`);
                Object.assign(row, patch);
              }
            } else if (table === "rules") {
              const rule = rules.find((r) => r.id === value);
              if (rule) Object.assign(rule, patch);
            }
            return Promise.resolve({ error: null });
          }
          return builder;
        },
        or: () => builder,
        // PostgREST applies the filters; the mock has to as well, or a query
        // that asks only for enabled rules appears to return disabled ones.
        returns: async () => {
          if (table === "folders") return { data: rows };
          const filtered = rules.filter((rule) =>
            filters.enabled === undefined
              ? true
              : (rule.enabled ?? true) === filters.enabled,
          );
          return { data: filtered };
        },
      };
      return builder;
    },
  }),
}));

vi.mock("@/lib/providers", () => ({ adapterForMailbox: () => ({}) }));

const { reconcileFolders } = await import("@/lib/folders/reconcile");

function mailbox(): Mailbox {
  return { id: "mb-1", org_id: "org-1", provider: "outlook" } as Mailbox;
}

function remote(overrides: Partial<ProviderFolder> = {}): ProviderFolder {
  return {
    id: "p1",
    name: "Receipts",
    path: "Receipts",
    parentId: null,
    kind: "user",
    messageCount: 10,
    ...overrides,
  };
}

/** An adapter that would throw if anything tried to change the mailbox. */
function readOnlyAdapter(folders: ProviderFolder[]) {
  const forbidden = () => {
    throw new Error("reconciliation must never write to the mail account");
  };
  return {
    listFolders: async () => folders,
    createFolder: forbidden,
    renameFolder: forbidden,
    deleteFolder: forbidden,
    moveOrLabel: forbidden,
  } as never;
}

beforeEach(() => {
  rows = [];
  rules = [];
  writes.length = 0;
});

describe("reconciling folders with the mailbox", () => {
  it("records folders the person already had, which we had never seen", async () => {
    const result = await reconcileFolders(
      mailbox(),
      readOnlyAdapter([
        remote({ id: "p1", path: "Receipts" }),
        remote({ id: "p2", path: "Clients/Acme", name: "Acme" }),
      ]),
    );

    expect(result.added).toEqual(["Receipts", "Clients/Acme"]);
    expect(rows).toHaveLength(2);
    // Theirs, not ours.
    expect(rows.every((r) => r.kind === "user" && r.origin === "provider")).toBe(true);
  });

  it("keeps nested paths whole rather than flattening them", async () => {
    await reconcileFolders(
      mailbox(),
      readOnlyAdapter([remote({ id: "p3", path: "Clients/Acme/Invoices", name: "Invoices" })]),
    );
    expect(rows[0]!.path).toBe("Clients/Acme/Invoices");
  });

  it("ignores the inbox, Sent and other provider folders", async () => {
    const result = await reconcileFolders(
      mailbox(),
      readOnlyAdapter([
        remote({ id: "inbox", path: "Inbox", kind: "system" }),
        remote({ id: "p1", path: "Receipts" }),
      ]),
    );
    expect(result.added).toEqual(["Receipts"]);
    expect(result.total).toBe(1);
  });

  it("follows a rename made in the mail client, and takes the rules with it", async () => {
    rows = [
      {
        id: "f1",
        mailbox_id: "mb-1",
        provider_folder_id: "p1",
        name: "Receipts",
        path: "Receipts",
        kind: "managed",
        is_active: true,
        message_count: 10,
      },
    ];
    rules = [{ id: "r1", action: { type: "move", folder_path: "Receipts" } }];

    const result = await reconcileFolders(
      mailbox(),
      readOnlyAdapter([remote({ id: "p1", path: "Money/Receipts", name: "Receipts" })]),
    );

    expect(result.repathed).toEqual([{ from: "Receipts", to: "Money/Receipts" }]);
    expect(rows[0]!.path).toBe("Money/Receipts");
    // A rule pointing at the old path would silently stop firing.
    expect(rules[0]!.action.folder_path).toBe("Money/Receipts");
    expect(result.added).toEqual([]);
  });

  it("stops offering a folder deleted in the mail client, without losing its history", async () => {
    rows = [
      {
        id: "f1",
        mailbox_id: "mb-1",
        provider_folder_id: "p1",
        name: "Old",
        path: "Old",
        kind: "managed",
        is_active: true,
        message_count: 3,
      },
    ];

    const result = await reconcileFolders(mailbox(), readOnlyAdapter([]));

    expect(result.deactivated).toEqual(["Old"]);
    // The row survives: decisions filed into it still have to make sense.
    expect(rows).toHaveLength(1);
    expect(rows[0]!.is_active).toBe(false);
  });

  it("writes nothing when the mailbox matches what we already had", async () => {
    rows = [
      {
        id: "f1",
        mailbox_id: "mb-1",
        provider_folder_id: "p1",
        name: "Receipts",
        path: "Receipts",
        kind: "managed",
        is_active: true,
        message_count: 10,
      },
    ];
    const result = await reconcileFolders(mailbox(), readOnlyAdapter([remote({ id: "p1" })]));
    expect(writes).toEqual([]);
    expect(result).toMatchObject({ added: [], repathed: [], deactivated: [] });
  });

  it("never touches the mail account", async () => {
    // readOnlyAdapter throws on any mutating call; reaching the end proves
    // reconciliation only read.
    await expect(
      reconcileFolders(mailbox(), readOnlyAdapter([remote(), remote({ id: "p2", path: "Other" })])),
    ).resolves.toMatchObject({ total: 2 });
  });
});

/**
 * A rename follows the folder. A deletion cannot, and until now the rule was
 * left aiming at a folder that no longer existed — so it fired on every
 * matching message and failed on every one, filling a real user's activity
 * feed with "labelId not found" and filing nothing.
 *
 * Switching the rule off is the honest answer. Recreating a folder somebody
 * deleted on purpose would be the product overruling them.
 */
describe("a folder deleted in the mail client", () => {
  function rule(over: Partial<{ id: string; name: string; enabled: boolean; path: string }> = {}) {
    return {
      id: over.id ?? "r1",
      name: over.name ?? "Invoices to Acumatica",
      enabled: over.enabled ?? true,
      action: { type: "move", folder_path: over.path ?? "Acumatica" },
    };
  }

  beforeEach(() => {
    rows = [
      {
        id: "f1", mailbox_id: "mb-1", provider_folder_id: "Label_dead",
        name: "Acumatica", path: "Acumatica", kind: "managed",
        is_active: true, message_count: 3,
      },
    ];
  });

  it("stops the rules that filed into it", async () => {
    rules = [rule()];

    const result = await reconcileFolders(mailbox(), readOnlyAdapter([]));

    expect(result.deactivated).toEqual(["Acumatica"]);
    expect(result.disabledRules).toEqual([
      { id: "r1", name: "Invoices to Acumatica", path: "Acumatica" },
    ]);
    expect(rules[0].enabled).toBe(false);
  });

  it("leaves rules aimed at folders that still exist alone", async () => {
    rules = [rule({ id: "r2", name: "Keep", path: "Receipts" })];
    rows.push({
      id: "f2", mailbox_id: "mb-1", provider_folder_id: "p1",
      name: "Receipts", path: "Receipts", kind: "managed",
      is_active: true, message_count: 1,
    });

    const result = await reconcileFolders(
      mailbox(),
      readOnlyAdapter([remote({ id: "p1", path: "Receipts" })]),
    );

    expect(result.deactivated).toEqual(["Acumatica"]);
    expect(result.disabledRules).toEqual([]);
    expect(rules[0].enabled).toBe(true);
  });

  /** The folder row survives: decisions point at it and must still read. */
  it("keeps the folder as history rather than deleting it", async () => {
    rules = [];
    await reconcileFolders(mailbox(), readOnlyAdapter([]));

    expect(rows).toHaveLength(1);
    expect(rows[0].is_active).toBe(false);
  });
});

/**
 * The first cut of this only disabled rules for folders it retired during
 * that same run. A folder deactivated by an earlier sweep kept its rules,
 * so the exact mailbox that prompted the fix — folders already marked
 * inactive hours before — would have gone on failing forever.
 */
describe("rules left over from an earlier deletion", () => {
  it("switches off rules aimed at a folder retired by a previous run", async () => {
    rows = [
      {
        id: "f1", mailbox_id: "mb-1", provider_folder_id: "Label_dead",
        name: "Acumatica", path: "Acumatica", kind: "managed",
        // Already inactive: a sweep hours ago noticed it had gone.
        is_active: false, message_count: 0,
      },
    ];
    rules = [
      { id: "r1", name: "Internal invoices", enabled: true,
        action: { type: "move", folder_path: "Acumatica" } },
    ];

    const result = await reconcileFolders(mailbox(), readOnlyAdapter([]));

    // Nothing newly deactivated — the row was already off.
    expect(result.deactivated).toEqual([]);
    // But the rule is finally stopped.
    expect(result.disabledRules).toEqual([
      { id: "r1", name: "Internal invoices", path: "Acumatica" },
    ]);
    expect(rules[0].enabled).toBe(false);
  });

  it("settles down instead of rewriting the same rules every sweep", async () => {
    rows = [
      {
        id: "f1", mailbox_id: "mb-1", provider_folder_id: "Label_dead",
        name: "Acumatica", path: "Acumatica", kind: "managed",
        is_active: false, message_count: 0,
      },
    ];
    rules = [
      { id: "r1", name: "Internal invoices", enabled: false,
        action: { type: "move", folder_path: "Acumatica" } },
    ];

    const result = await reconcileFolders(mailbox(), readOnlyAdapter([]));

    // Already off, so there is nothing to report and nothing to write.
    expect(result.disabledRules).toEqual([]);
  });
});
