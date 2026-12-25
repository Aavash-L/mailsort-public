import { describe, expect, it } from "vitest";
import {
  classifiablePaths,
  organizationPlanSchema,
  planFolderPaths,
  planIsConfirmable,
  validatePlan,
} from "@/lib/onboarding/plan";
import type { OrganizationPlan } from "@/lib/onboarding/plan";

function plan(overrides: Partial<OrganizationPlan> = {}): OrganizationPlan {
  return organizationPlanSchema.parse({
    version: 1,
    template: "personal",
    summary: "A tidy inbox.",
    folders: [
      { path: "Receipts", description: "Purchases", examples: ["amazon.com"], existing: false },
      { path: "Travel", description: "Trips", examples: [], existing: false },
    ],
    rules: [],
    review_folder: "Review",
    ...overrides,
  });
}

describe("organizationPlanSchema", () => {
  it("fills in the defaults a model tends to omit", () => {
    const parsed = organizationPlanSchema.parse({
      template: "creator",
      summary: "s",
      folders: [{ path: "Brand Deals", description: "d" }],
    });
    expect(parsed.version).toBe(1);
    expect(parsed.review_folder).toBe("Review");
    expect(parsed.rules).toEqual([]);
    expect(parsed.folders[0]!.examples).toEqual([]);
  });

  it("refuses a plan with no folders", () => {
    expect(() =>
      organizationPlanSchema.parse({
        template: "personal",
        summary: "s",
        folders: [],
      }),
    ).toThrow();
  });

  it("refuses a rule with no conditions", () => {
    expect(() =>
      organizationPlanSchema.parse({
        template: "personal",
        summary: "s",
        folders: [{ path: "A", description: "d" }],
        rules: [{ name: "r", match: "any", conditions: [], folder_path: "A" }],
      }),
    ).toThrow();
  });
});

describe("validatePlan", () => {
  it("passes a sound plan", () => {
    expect(validatePlan(plan())).toEqual([]);
    expect(planIsConfirmable(plan())).toBe(true);
  });

  it("catches two folders that differ only in case", () => {
    const problems = validatePlan(
      plan({
        folders: [
          { path: "Receipts", description: "d", examples: [], existing: false },
          { path: "receipts", description: "d", examples: [], existing: false },
        ],
      }),
    );
    expect(problems.some((p) => p.severity === "error" && /duplicate/i.test(p.message))).toBe(true);
  });

  /** Creating "Clients/Acme" without "Clients" builds a tree nobody agreed to. */
  it("requires a nested folder's parent to be in the plan", () => {
    const problems = validatePlan(
      plan({
        folders: [{ path: "Clients/Acme", description: "d", examples: [], existing: false }],
      }),
    );
    expect(problems.some((p) => p.severity === "error" && /needs a parent/.test(p.message))).toBe(true);
  });

  it("accepts a nested folder whose parent is present", () => {
    const problems = validatePlan(
      plan({
        folders: [
          { path: "Clients", description: "d", examples: [], existing: false },
          { path: "Clients/Acme", description: "d", examples: [], existing: false },
        ],
      }),
    );
    expect(problems.filter((p) => p.severity === "error")).toEqual([]);
  });

  it("catches a rule pointing at a folder that does not exist", () => {
    const problems = validatePlan(
      plan({
        rules: [
          {
            name: "Nike",
            match: "any",
            conditions: [{ field: "sender_domain", op: "equals", value: "nike.com" }],
            folder_path: "Brand Deals",
          },
        ],
      }),
    );
    expect(problems.some((p) => p.severity === "error" && /not in the plan/.test(p.message))).toBe(true);
    expect(planIsConfirmable(plan({
      rules: [
        {
          name: "Nike",
          match: "any",
          conditions: [{ field: "sender_domain", op: "equals", value: "nike.com" }],
          folder_path: "Brand Deals",
        },
      ],
    }))).toBe(false);
  });

  it("catches an empty condition value", () => {
    const problems = validatePlan(
      plan({
        rules: [
          {
            name: "Broken",
            match: "any",
            conditions: [{ field: "sender_domain", op: "equals", value: "  " }],
            folder_path: "Receipts",
          },
        ],
      }),
    );
    expect(problems.some((p) => /empty condition/.test(p.message))).toBe(true);
  });

  it("warns, but does not block, on deep nesting", () => {
    const problems = validatePlan(
      plan({
        folders: [
          { path: "A", description: "d", examples: [], existing: false },
          { path: "A/B", description: "d", examples: [], existing: false },
          { path: "A/B/C", description: "d", examples: [], existing: false },
          { path: "A/B/C/D", description: "d", examples: [], existing: false },
        ],
      }),
    );
    expect(problems.some((p) => p.severity === "warning" && /nested/.test(p.message))).toBe(true);
    expect(problems.filter((p) => p.severity === "error")).toEqual([]);
  });

  /** Review is a pipeline destination, not a category the model may choose. */
  it("warns when the review folder is also listed as a category", () => {
    const problems = validatePlan(
      plan({
        folders: [
          { path: "Receipts", description: "d", examples: [], existing: false },
          { path: "Review", description: "d", examples: [], existing: false },
        ],
      }),
    );
    expect(problems.some((p) => p.severity === "warning" && /review folder/.test(p.message))).toBe(true);
  });

  it("warns about an unwieldy number of folders", () => {
    const many = Array.from({ length: 45 }, (_, i) => ({
      path: `Folder ${i}`,
      description: "d",
      examples: [],
      existing: false,
    }));
    const problems = validatePlan(plan({ folders: many }));
    expect(problems.some((p) => /a lot to start with/.test(p.message))).toBe(true);
  });
});

describe("planFolderPaths", () => {
  it("includes the review folder", () => {
    expect(planFolderPaths(plan())).toContain("Review");
  });

  it("does not duplicate a review folder already listed", () => {
    const paths = planFolderPaths(
      plan({
        folders: [
          { path: "Receipts", description: "d", examples: [], existing: false },
          { path: "Review", description: "d", examples: [], existing: false },
        ],
      }),
    );
    expect(paths.filter((p) => p === "Review")).toHaveLength(1);
  });

  /** Creation order matters: a child cannot be made before its parent. */
  it("orders parents before their children", () => {
    const paths = planFolderPaths(
      plan({
        folders: [
          { path: "Clients/Acme/Invoices", description: "d", examples: [], existing: false },
          { path: "Clients", description: "d", examples: [], existing: false },
          { path: "Clients/Acme", description: "d", examples: [], existing: false },
        ],
      }),
    );
    expect(paths.indexOf("Clients")).toBeLessThan(paths.indexOf("Clients/Acme"));
    expect(paths.indexOf("Clients/Acme")).toBeLessThan(
      paths.indexOf("Clients/Acme/Invoices"),
    );
  });
});

describe("classifiablePaths", () => {
  it("excludes the review folder from what the classifier may pick", () => {
    const paths = classifiablePaths(plan());
    expect(paths).toContain("Receipts");
    expect(paths).not.toContain("Review");
  });

  it("excludes it under a custom name too", () => {
    const paths = classifiablePaths(plan({ review_folder: "Needs a look" }));
    expect(paths).not.toContain("Needs a look");
  });
});

describe("plan limits", () => {
  const three = () =>
    plan({
      folders: [
        { path: "A", description: "d", examples: [], existing: false },
        { path: "B", description: "d", examples: [], existing: false },
        { path: "C", description: "d", examples: [], existing: false },
      ],
    });

  it("accepts a plan inside the ceiling", () => {
    expect(planIsConfirmable(three(), { maxFolders: 3 })).toBe(true);
  });

  /** Better to say so in the preview than to refuse at the confirm button. */
  it("blocks a plan over the ceiling, and says what the limit is", () => {
    const over = plan({
      folders: [
        ...three().folders,
        { path: "D", description: "d", examples: [], existing: false },
      ],
    });

    const problems = validatePlan(over, { maxFolders: 3 });
    const error = problems.find((p) => p.severity === "error");
    expect(error?.message).toContain("3 folders");
    expect(error?.message).toContain("4");
    expect(planIsConfirmable(over, { maxFolders: 3 })).toBe(false);
  });

  it("applies no ceiling when the plan sets none", () => {
    const many = plan({
      folders: Array.from({ length: 20 }, (_, i) => ({
        path: `Folder ${i}`,
        description: "d",
        examples: [],
        existing: false,
      })),
    });
    expect(planIsConfirmable(many, { maxFolders: null })).toBe(true);
    expect(planIsConfirmable(many)).toBe(true);
  });

  /** The review folder is machinery, not one of the user's categories. */
  it("does not count the review folder against the ceiling", () => {
    expect(three().folders).toHaveLength(3);
    expect(planFolderPaths(three())).toHaveLength(4);
    expect(planIsConfirmable(three(), { maxFolders: 3 })).toBe(true);
  });
});
