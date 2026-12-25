import { describe, expect, it } from "vitest";
import {
  canonicalName,
  evaluateAutoCreate,
  findBestFolder,
  isInsideApprovedRoots,
  similarity,
} from "@/lib/classification/folders";

const EXISTING = [
  "Receipts",
  "Travel",
  "Newsletters",
  "Brand Deals",
  "Clients/Acme Corp",
  "Clients/Globex",
];

describe("canonicalName", () => {
  it("strips corporate noise so brand and legal names converge", () => {
    expect(canonicalName("Acme Corp")).toBe(canonicalName("Acme"));
    expect(canonicalName("Globex Inc.")).toBe(canonicalName("Globex"));
    expect(canonicalName("The Acme Company")).toBe(canonicalName("Acme"));
  });

  it("ignores punctuation and case", () => {
    expect(canonicalName("Brand-Deals!")).toBe(canonicalName("brand deals"));
  });
});

describe("similarity", () => {
  it("scores identical names as 1", () => {
    expect(similarity("Receipts", "receipts")).toBe(1);
  });

  it("scores a typo highly", () => {
    expect(similarity("Receipts", "Reciepts")).toBeGreaterThan(0.7);
  });

  it("scores unrelated names low", () => {
    expect(similarity("Receipts", "Travel")).toBeLessThan(0.5);
  });
});

describe("findBestFolder", () => {
  it("finds an exact match regardless of case", () => {
    const match = findBestFolder("receipts", EXISTING)!;
    expect(match.path).toBe("Receipts");
    expect(match.exact).toBe(true);
  });

  /** The headline case from the spec: "Acme" must not become a second folder. */
  it("matches Acme to the existing Acme Corp", () => {
    const match = findBestFolder("Clients/Acme", EXISTING)!;
    expect(match.path).toBe("Clients/Acme Corp");
    expect(match.exact).toBe(false);
  });

  it("does not match across different nesting depths", () => {
    // A top-level "Acme Corp" is a different folder from Clients/Acme Corp.
    expect(findBestFolder("Acme Corp", EXISTING)).toBeNull();
  });

  it("returns null when nothing is close enough", () => {
    expect(findBestFolder("Cryptocurrency", EXISTING)).toBeNull();
  });

  it("returns null for an empty candidate", () => {
    expect(findBestFolder("   ", EXISTING)).toBeNull();
  });

  it("picks the closest of several candidates", () => {
    const match = findBestFolder("Clients/Globex Inc", EXISTING)!;
    expect(match.path).toBe("Clients/Globex");
  });
});

describe("isInsideApprovedRoots", () => {
  const roots = ["Clients", "Receipts"];

  it("allows a child of an approved root", () => {
    expect(isInsideApprovedRoots("Clients/NewCo", roots)).toBe(true);
  });

  it("allows the root itself", () => {
    expect(isInsideApprovedRoots("Receipts", roots)).toBe(true);
  });

  it("rejects a new top-level folder", () => {
    expect(isInsideApprovedRoots("Crypto", roots)).toBe(false);
  });

  it("rejects a lookalike prefix that is not a real ancestor", () => {
    expect(isInsideApprovedRoots("ClientsArchive/NewCo", roots)).toBe(false);
  });

  it("rejects everything when nothing has been approved", () => {
    expect(isInsideApprovedRoots("Clients/NewCo", [])).toBe(false);
  });
});

describe("evaluateAutoCreate", () => {
  const base = {
    existingPaths: EXISTING,
    approvedRoots: ["Clients", "Receipts", "Travel"],
    autoCreateEnabled: true,
    observedCount: 5,
    minObservations: 2,
  };

  it("creates a folder that clears every guard", () => {
    const decision = evaluateAutoCreate({ ...base, candidatePath: "Clients/NewCo" });
    expect(decision.allowed).toBe(true);
    expect(decision.resolvedPath).toBe("Clients/NewCo");
  });

  /** Guard 1: an existing near-match always wins over a new folder. */
  it("reuses a near-duplicate instead of creating one", () => {
    const decision = evaluateAutoCreate({ ...base, candidatePath: "Clients/Acme" });
    expect(decision.allowed).toBe(false);
    expect(decision.resolvedPath).toBe("Clients/Acme Corp");
    expect(decision.reason).toContain("Acme Corp");
  });

  it("reports an exact existing folder without creating it", () => {
    const decision = evaluateAutoCreate({ ...base, candidatePath: "Travel" });
    expect(decision.allowed).toBe(false);
    expect(decision.resolvedPath).toBe("Travel");
  });

  /** Guard 2: never invent a folder outside the approved structure. */
  it("refuses a new top-level folder", () => {
    const decision = evaluateAutoCreate({ ...base, candidatePath: "Crypto" });
    expect(decision.allowed).toBe(false);
    expect(decision.resolvedPath).toBeNull();
    expect(decision.reason).toContain("outside the approved");
  });

  /** Guard 3: one email is not a category. */
  it("refuses to create a folder for a single sighting", () => {
    const decision = evaluateAutoCreate({
      ...base,
      candidatePath: "Clients/NewCo",
      observedCount: 1,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("1 message");
  });

  it("creates once the threshold is met exactly", () => {
    const decision = evaluateAutoCreate({
      ...base,
      candidatePath: "Clients/NewCo",
      observedCount: 2,
    });
    expect(decision.allowed).toBe(true);
  });

  it("honours the per-mailbox off switch", () => {
    const decision = evaluateAutoCreate({
      ...base,
      candidatePath: "Clients/NewCo",
      autoCreateEnabled: false,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("off for this mailbox");
  });

  it("still reuses an existing folder when creation is off", () => {
    const decision = evaluateAutoCreate({
      ...base,
      candidatePath: "Clients/Acme",
      autoCreateEnabled: false,
    });
    expect(decision.resolvedPath).toBe("Clients/Acme Corp");
  });

  it("refuses an empty path", () => {
    const decision = evaluateAutoCreate({ ...base, candidatePath: "  /  " });
    expect(decision.allowed).toBe(false);
    expect(decision.resolvedPath).toBeNull();
  });

  it("respects a raised observation threshold", () => {
    const decision = evaluateAutoCreate({
      ...base,
      candidatePath: "Clients/NewCo",
      observedCount: 3,
      minObservations: 5,
    });
    expect(decision.allowed).toBe(false);
  });
});
