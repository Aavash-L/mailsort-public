import { z } from "zod";
import { comparablePath, normalizePath, splitPath } from "@/lib/providers/path";

/**
 * The Organization Plan is the contract between the onboarding chat and the
 * rest of the system: folders to create, rules to save, and the folder that
 * catches anything the classifier is unsure about.
 *
 * It is user-facing — they see it, edit it in plain English, and approve it —
 * so it stays small and readable rather than mirroring the database.
 */

export const RULE_FIELDS = [
  "sender_email",
  "sender_domain",
  "sender_name",
  "subject",
  "recipient",
  "list_id",
] as const;

export const RULE_OPS = [
  "equals",
  "contains",
  "starts_with",
  "ends_with",
  "in",
] as const;

export const planFolderSchema = z.object({
  path: z
    .string()
    .min(1)
    .describe('Folder path, "/" for nesting, e.g. "Clients/Acme".'),
  description: z
    .string()
    .describe("One short line explaining what belongs here."),
  examples: z
    .array(z.string())
    .default([])
    .describe("Sender domains from the scan that would land here."),
  existing: z
    .boolean()
    .default(false)
    .describe(
      "True when this folder is already in the mailbox and you are keeping it.",
    ),
});

export const planRuleSchema = z.object({
  name: z.string().min(1).describe("Short label, e.g. 'Nike and Adidas'."),
  match: z.enum(["all", "any"]).default("any"),
  conditions: z
    .array(
      z.object({
        field: z.enum(RULE_FIELDS),
        op: z.enum(RULE_OPS),
        value: z.string().describe("Comma-separated when the operator is `in`."),
      }),
    )
    .min(1),
  folder_path: z.string().min(1).describe("Must be one of the plan's folders."),
});

export const organizationPlanSchema = z.object({
  version: z.literal(1).default(1),
  template: z
    .enum(["personal", "creator", "accountant", "business", "custom"])
    .describe("Closest starting point for this mailbox."),
  summary: z
    .string()
    .describe("A sentence or two, addressed to the user, about the shape of this plan."),
  folders: z.array(planFolderSchema).min(1),
  rules: z.array(planRuleSchema).default([]),
  review_folder: z
    .string()
    .default("Review")
    .describe("Where anything uncertain goes. Never a category."),
});

export type OrganizationPlan = z.infer<typeof organizationPlanSchema>;
export type PlanFolder = z.infer<typeof planFolderSchema>;
export type PlanRule = z.infer<typeof planRuleSchema>;

export interface PlanProblem {
  severity: "error" | "warning";
  message: string;
  path?: string;
}

/**
 * Structural validation the model cannot be trusted to get right every time.
 * Errors block confirmation; warnings are shown but do not.
 */
export function validatePlan(
  plan: OrganizationPlan,
  options: { maxFolders?: number | null } = {},
): PlanProblem[] {
  const problems: PlanProblem[] = [];

  // A plan limit, checked here so the preview can say so before the user
  // commits to a structure they cannot have.
  const ceiling = options.maxFolders;
  if (ceiling != null && plan.folders.length > ceiling) {
    problems.push({
      severity: "error",
      message:
        `Your plan allows ${ceiling} folder${ceiling === 1 ? "" : "s"}, and ` +
        `this has ${plan.folders.length}. Ask for fewer, or upgrade.`,
    });
  }
  const seen = new Map<string, string>();

  for (const folder of plan.folders) {
    const normalized = normalizePath(folder.path);

    if (!normalized) {
      problems.push({
        severity: "error",
        message: `"${folder.path}" is not a usable folder name`,
        path: folder.path,
      });
      continue;
    }

    const key = comparablePath(normalized);
    const duplicate = seen.get(key);
    if (duplicate) {
      problems.push({
        severity: "error",
        message: `"${folder.path}" duplicates "${duplicate}"`,
        path: folder.path,
      });
    } else {
      seen.set(key, folder.path);
    }

    if (splitPath(normalized).length > 3) {
      problems.push({
        severity: "warning",
        message: `"${normalized}" is deeply nested; mail gets hard to find below three levels`,
        path: folder.path,
      });
    }
  }

  // Every nested folder needs its parent in the plan, or creation produces a
  // tree the user never agreed to.
  for (const folder of plan.folders) {
    const segments = splitPath(normalizePath(folder.path));
    if (segments.length < 2) continue;
    const parent = segments.slice(0, -1).join("/");
    if (!seen.has(comparablePath(parent))) {
      problems.push({
        severity: "error",
        message: `"${folder.path}" needs a parent folder "${parent}" in the plan`,
        path: folder.path,
      });
    }
  }

  for (const rule of plan.rules) {
    if (!seen.has(comparablePath(rule.folder_path))) {
      problems.push({
        severity: "error",
        message: `Rule "${rule.name}" files into "${rule.folder_path}", which is not in the plan`,
        path: rule.folder_path,
      });
    }
    for (const condition of rule.conditions) {
      if (!condition.value.trim()) {
        problems.push({
          severity: "error",
          message: `Rule "${rule.name}" has an empty condition`,
        });
      }
    }
  }

  // Review is a destination the pipeline owns; listing it as a category would
  // let the model file into it and skip the confidence gate.
  const reviewKey = comparablePath(plan.review_folder);
  if (seen.has(reviewKey)) {
    problems.push({
      severity: "warning",
      message: `"${plan.review_folder}" is the review folder and does not need to be a category too`,
    });
  }

  if (plan.folders.length > 40) {
    problems.push({
      severity: "warning",
      message: `${plan.folders.length} folders is a lot to start with; fewer tends to work better`,
    });
  }

  return problems;
}

export function planIsConfirmable(
  plan: OrganizationPlan,
  options: { maxFolders?: number | null } = {},
): boolean {
  return !validatePlan(plan, options).some((p) => p.severity === "error");
}

/** Every path the plan will create, review folder included, parents first. */
export function planFolderPaths(plan: OrganizationPlan): string[] {
  const paths = plan.folders
    .map((f) => normalizePath(f.path))
    .filter(Boolean);

  const review = normalizePath(plan.review_folder);
  if (review && !paths.some((p) => comparablePath(p) === comparablePath(review))) {
    paths.push(review);
  }

  // Shallowest first so a parent always exists before its child.
  return [...new Set(paths)].sort(
    (a, b) => splitPath(a).length - splitPath(b).length || a.localeCompare(b),
  );
}

/** Paths the classifier may file into — everything except Review. */
export function classifiablePaths(plan: OrganizationPlan): string[] {
  const review = comparablePath(plan.review_folder);
  return planFolderPaths(plan).filter((p) => comparablePath(p) !== review);
}
