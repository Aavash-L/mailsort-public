import { describe, expect, it, beforeEach, vi } from "vitest";
import type { Mailbox } from "@/lib/db/types";

/**
 * The chat box now changes folders as well as rules — "rename Work to
 * Clients", "delete Newsletters". Two things have to hold: a rule may target
 * a folder created in the same sentence, and anything we decline has to be
 * said out loud rather than silently dropped.
 */

interface Row {
  [key: string]: unknown;
}

const tables: Record<string, Row[]> = { folders: [], rules: [] };
const order: string[] = [];

function builderFor(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  const matching = () => tables[table].filter((row) => filters.every((f) => f(row)));

  const builder = {
    select: () => builder,
    eq(column: string, value: unknown) {
      filters.push((row) => row[column] === value);
      return builder;
    },
    insert(row: Row) {
      order.push(`rule:${row.name}`);
      tables[table].push(row);
      return Promise.resolve({ error: null });
    },
    upsert(row: Row) {
      tables[table].push(row);
      return Promise.resolve({ error: null });
    },
    delete() {
      return {
        eq(column: string, value: unknown) {
          filters.push((row) => row[column] === value);
          return this;
        },
        then(resolve: (v: { count: number }) => unknown) {
          const doomed = new Set(matching());
          tables[table] = tables[table].filter((row) => !doomed.has(row));
          return Promise.resolve({ count: doomed.size }).then(resolve);
        },
      };
    },
    async returns() {
      return { data: matching().map((row) => structuredClone(row)), error: null };
    },
    async maybeSingle() {
      return { data: structuredClone(matching()[0] ?? null), error: null };
    },
  };
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: (table: string) => builderFor(table) }),
}));

const audit = vi.fn(async () => {});
vi.mock("@/lib/audit", () => ({ recordAudit: audit }));

let folderVerdict: { allowed: boolean; plan: string; reason?: string } = {
  allowed: true,
  plan: "pro",
};
vi.mock("@/lib/billing/limits", () => ({
  canCreateFolder: async () => folderVerdict,
}));

vi.mock("@/lib/providers", () => ({
  adapterForMailbox: () => ({
    createFolder: async (path: string) => {
      order.push(`folder:${path}`);
      return { id: `pid-${path}`, name: path.split("/").pop()!, path };
    },
  }),
}));

const { applyRuleChange, isDestructive, touchesFolders } = await import(
  "@/lib/rules/editor"
);

const mailbox = {
  id: "mb-1",
  org_id: "org-1",
  provider: "gmail",
} as unknown as Mailbox;

function proposal(over: Partial<Parameters<typeof applyRuleChange>[0]["proposal"]> = {}) {
  return {
    reply: "Done.",
    create: [],
    delete_rule_names: [],
    folder_operations: [],
    ...over,
  } as Parameters<typeof applyRuleChange>[0]["proposal"];
}

const rule = (name: string, folderPath: string) => ({
  name,
  action: "move" as const,
  match: "any" as const,
  conditions: [
    { field: "sender_domain" as const, op: "equals" as const, value: "stripe.com" },
  ],
  folder_path: folderPath,
});

beforeEach(() => {
  tables.folders = [];
  tables.rules = [];
  order.length = 0;
  audit.mockClear();
  folderVerdict = { allowed: true, plan: "pro" };
});

describe("applying a proposal", () => {
  it("creates the folder before the rule that points at it", async () => {
    const outcome = await applyRuleChange({
      mailbox,
      actorUserId: "u1",
      proposal: proposal({
        folder_operations: [
          {
            op: "create",
            path: "Payments",
            new_path: "",
            move_messages_to: "",
            reason: "For Stripe",
          },
        ],
        create: [rule("Stripe", "Payments")],
      }),
    });

    expect(outcome.created).toBe(1);
    expect(outcome.problems).toEqual([]);
    expect(order).toEqual(["folder:Payments", "rule:Stripe"]);
  });

  it("refuses a rule aimed at a folder that does not exist, and says so", async () => {
    const outcome = await applyRuleChange({
      mailbox,
      actorUserId: "u1",
      proposal: proposal({ create: [rule("Stripe", "Nowhere")] }),
    });

    expect(outcome.created).toBe(0);
    expect(outcome.problems[0]).toContain("Nowhere");
  });

  /** A free account asking for a fourth folder hears the limit, not silence. */
  it("passes a plan refusal through to the user", async () => {
    folderVerdict = {
      allowed: false,
      plan: "free",
      reason: "Your plan covers 3 folders",
    };

    const outcome = await applyRuleChange({
      mailbox,
      actorUserId: "u1",
      proposal: proposal({
        folder_operations: [
          {
            op: "create",
            path: "Payments",
            new_path: "",
            move_messages_to: "",
            reason: "",
          },
        ],
      }),
    });

    expect(outcome.folderChanges).toEqual([]);
    expect(outcome.problems[0]).toContain("3 folders");
    expect(order).toEqual([]);
  });

  /**
   * "Don't sort my family's mail." The rule has to exist — otherwise the
   * classifier files it anyway — but its job is to do nothing.
   */
  it("writes a leave-in-inbox rule as a skip, above the filing rules", async () => {
    const outcome = await applyRuleChange({
      mailbox,
      actorUserId: "u1",
      proposal: proposal({
        create: [{ ...rule("Family", ""), action: "leave_in_inbox" as const }],
      }),
    });

    expect(outcome.created).toBe(1);
    expect(outcome.problems).toEqual([]);

    const saved = tables.rules[0]!;
    expect(saved.action).toEqual({ type: "skip" });
    // Lower number wins, so "don't touch this" beats "file this".
    expect(saved.priority as number).toBeLessThan(30);
  });

  it("does not demand a folder for a rule that files nothing", async () => {
    // A move rule aimed at nowhere is refused; a leave-alone rule is not.
    const outcome = await applyRuleChange({
      mailbox,
      actorUserId: "u1",
      proposal: proposal({
        create: [{ ...rule("Family", "Nowhere"), action: "leave_in_inbox" as const }],
      }),
    });
    expect(outcome.created).toBe(1);
    expect(outcome.problems).toEqual([]);
  });

  it("records the edit in the audit log", async () => {
    await applyRuleChange({
      mailbox,
      actorUserId: "u1",
      proposal: proposal({ delete_rule_names: ["Old thing"] }),
    });
    expect(audit).toHaveBeenCalledOnce();
  });
});

describe("describing a proposal before it is applied", () => {
  it("knows when folders are involved", () => {
    expect(touchesFolders(proposal())).toBe(false);
    expect(
      touchesFolders(
        proposal({
          folder_operations: [
            {
              op: "rename",
              path: "Work",
              new_path: "Clients",
              move_messages_to: "",
              reason: "",
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  /** Only a removal earns the extra confirmation step. */
  it("treats a removal as destructive and a rename as not", () => {
    const renaming = proposal({
      folder_operations: [
        {
          op: "rename",
          path: "Work",
          new_path: "Clients",
          move_messages_to: "",
          reason: "",
        },
      ],
    });
    const removing = proposal({
      folder_operations: [
        {
          op: "remove",
          path: "Newsletters",
          new_path: "",
          move_messages_to: "",
          reason: "",
        },
      ],
    });

    expect(isDestructive(renaming)).toBe(false);
    expect(isDestructive(removing)).toBe(true);
  });
});
