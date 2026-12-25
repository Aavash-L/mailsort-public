import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (p: string) =>
  readFileSync(path.resolve(__dirname, "../../src", p), "utf8");

/**
 * A folder deleted in the mail client keeps its row: decisions point at it,
 * and the activity feed has to keep reading. But the row is history, not a
 * folder — and treating it as one blocked a real user three different ways.
 * She deleted "statement", tried to make it again, and was told she already
 * had one she could see was gone.
 */
describe("a folder that was deleted in the mail client", () => {
  it("comes back to life when the same name is created again", () => {
    const editor = src("lib/rules/editor.ts");
    const create = editor.slice(editor.indexOf('operation.op === "create"'));
    // Without this the row stays inactive: the folder exists in Gmail, looks
    // created, and is never offered to the sorter.
    expect(create.slice(0, 1400)).toContain("is_active: true");
  });

  it("does not hold its old name against a rename", () => {
    const ops = src("lib/folders/operations.ts");
    const clash = ops.slice(ops.indexOf("const clash ="), ops.indexOf("const clash =") + 400);
    expect(clash).toContain("f.is_active");
  });

  it("stops counting against the plan's folder allowance", () => {
    const limits = src("lib/billing/limits.ts");
    const check = limits.slice(limits.indexOf("export async function canCreateFolder"));
    expect(check.slice(0, 1200)).toContain('.eq("is_active", true)');
  });

  /** The row itself must survive, or old decisions stop rendering. */
  it("is still kept rather than deleted", () => {
    const reconcile = src("lib/folders/reconcile.ts");
    expect(reconcile).toContain("is_active: false");
    expect(reconcile).not.toMatch(/from\("folders"\)[\s\S]{0,80}\.delete\(\)/);
  });
});
