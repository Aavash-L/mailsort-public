import { describe, expect, it } from "vitest";
import {
  ancestorPaths,
  comparablePath,
  joinPath,
  leafName,
  normalizePath,
  parentPath,
  pathsEqual,
  sanitizeSegment,
  splitPath,
} from "@/lib/providers/path";

describe("path helpers", () => {
  it("splits and rejoins a nested path", () => {
    expect(splitPath("Clients/Acme/Invoices")).toEqual([
      "Clients",
      "Acme",
      "Invoices",
    ]);
    expect(joinPath(["Clients", "Acme"])).toBe("Clients/Acme");
  });

  it("drops empty segments from sloppy input", () => {
    expect(normalizePath("//Clients//Acme//")).toBe("Clients/Acme");
    expect(normalizePath("  ")).toBe("");
  });

  it("trims stray whitespace around separators", () => {
    expect(normalizePath("Clients / Acme")).toBe("Clients/Acme");
  });

  it("collapses inner whitespace so near-duplicates become one folder", () => {
    expect(sanitizeSegment("Brand  Deals")).toBe("Brand Deals");
    expect(sanitizeSegment("  Receipts ")).toBe("Receipts");
  });

  it("strips characters the providers reject inside a segment", () => {
    expect(sanitizeSegment("Acme\\Corp")).toBe("Acme Corp");
    expect(sanitizeSegment("Acme\tCorp")).toBe("Acme Corp");
  });

  it("caps a segment so a runaway AI name cannot be rejected upstream", () => {
    expect(sanitizeSegment("x".repeat(500))).toHaveLength(200);
  });

  it("lists ancestors so a nested folder can be created top down", () => {
    expect(ancestorPaths("Clients/Acme/Invoices")).toEqual([
      "Clients",
      "Clients/Acme",
      "Clients/Acme/Invoices",
    ]);
  });

  it("gives a single-segment path no ancestors beyond itself", () => {
    expect(ancestorPaths("Receipts")).toEqual(["Receipts"]);
    expect(parentPath("Receipts")).toBeNull();
  });

  it("finds the parent and the leaf", () => {
    expect(parentPath("Clients/Acme/Invoices")).toBe("Clients/Acme");
    expect(leafName("Clients/Acme/Invoices")).toBe("Invoices");
  });

  it("compares paths case- and spacing-insensitively", () => {
    expect(pathsEqual("Brand Deals", "brand deals")).toBe(true);
    expect(pathsEqual("Clients/Acme", "clients / acme")).toBe(true);
    expect(pathsEqual("Receipts", "Receipt")).toBe(false);
    expect(comparablePath("Clients/ACME")).toBe("clients/acme");
  });
});
