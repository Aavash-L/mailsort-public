import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Somebody with a working folder tree should have it used, not replaced.
 * Adoption turns what is already in the mailbox into a plan, so the rest of
 * setup is unchanged — and so that nothing of theirs is created twice.
 */

let profiles = new Map<string, { description: string; topDomains: string[] }>();

vi.mock("@/lib/folders/profile", () => ({
  profilesForMailbox: async () => profiles,
}));

const { adoptExistingPlan, hasStructureWorthKeeping, ADOPT_THRESHOLD } = await import(
  "@/lib/onboarding/adopt"
);

const folder = (path: string, messageCount = 10) => ({ path, messageCount });

beforeEach(() => {
  profiles = new Map();
});

describe("deciding whether to adopt", () => {
  it("adopts a real structure and proposes for an empty mailbox", () => {
    expect(hasStructureWorthKeeping([])).toBe(false);
    expect(hasStructureWorthKeeping([folder("Receipts"), folder("Work")])).toBe(false);
    expect(
      hasStructureWorthKeeping(
        Array.from({ length: ADOPT_THRESHOLD }, (_, i) => folder(`Folder ${i}`)),
      ),
    ).toBe(true);
  });
});

describe("adopting the folders someone already has", () => {
  it("marks every one of their folders as existing, so applying creates nothing", async () => {
    const plan = await adoptExistingPlan({
      mailboxId: "mb-1",
      existingFolders: [folder("Receipts"), folder("Clients/Acme"), folder("Clients/Acme/Invoices")],
    });

    const theirs = plan.folders.filter((f) => f.path !== plan.review_folder);
    expect(theirs).toHaveLength(3);
    expect(theirs.every((f) => f.existing)).toBe(true);
    // Nesting survives: their tree is kept as a tree.
    expect(theirs.map((f) => f.path)).toContain("Clients/Acme/Invoices");
  });

  it("describes each folder by what it holds, when that has been learned", async () => {
    profiles = new Map([
      ["Clients/Acme", { description: "invoices and correspondence from Acme Corp", topDomains: ["acme.com"] }],
    ]);

    const plan = await adoptExistingPlan({
      mailboxId: "mb-1",
      existingFolders: [folder("Clients/Acme", 42), folder("Odds and ends", 3)],
    });

    const acme = plan.folders.find((f) => f.path === "Clients/Acme")!;
    expect(acme.description).toBe("invoices and correspondence from Acme Corp");
    expect(acme.examples).toEqual(["acme.com"]);
    // No profile yet: say something true rather than invent a theme.
    const other = plan.folders.find((f) => f.path === "Odds and ends")!;
    expect(other.description).toMatch(/3 messages/);
  });

  it("adds a review folder, because uncertain mail needs somewhere to wait", async () => {
    const plan = await adoptExistingPlan({
      mailboxId: "mb-1",
      existingFolders: [folder("Receipts")],
    });
    expect(plan.review_folder).toBe("Review");
    expect(plan.folders.find((f) => f.path === "Review")?.existing).toBe(false);
  });

  it("reuses a review-like folder they already have rather than making a second one", async () => {
    const plan = await adoptExistingPlan({
      mailboxId: "mb-1",
      existingFolders: [folder("Receipts"), folder("Triage", 5)],
    });
    expect(plan.review_folder).toBe("Triage");
    expect(plan.folders.filter((f) => !f.existing)).toHaveLength(0);
  });

  it("leads with the folders they actually use, and respects the plan's ceiling", async () => {
    const plan = await adoptExistingPlan({
      mailboxId: "mb-1",
      existingFolders: [folder("Rare", 1), folder("Busy", 900), folder("Middling", 50)],
      maxFolders: 3,
    });
    expect(plan.folders[0]!.path).toBe("Busy");
    expect(plan.folders).toHaveLength(3); // two of theirs, plus Review
  });

  it("proposes no rules: their structure is the plan, not a guess about it", async () => {
    const plan = await adoptExistingPlan({
      mailboxId: "mb-1",
      existingFolders: [folder("Receipts")],
    });
    expect(plan.rules).toEqual([]);
    expect(plan.summary).toMatch(/keeping/i);
  });
});
