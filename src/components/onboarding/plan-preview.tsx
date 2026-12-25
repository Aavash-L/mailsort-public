"use client";

import { Fragment } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { OrganizationPlan, PlanProblem } from "@/lib/onboarding/plan";

/**
 * What the user is actually approving. Shows the folder tree as it will look
 * in their mailbox, so "yes" means yes to something they can see.
 */
export function PlanPreview({
  plan,
  problems,
}: {
  plan: OrganizationPlan;
  problems: PlanProblem[];
}) {
  const errors = problems.filter((p) => p.severity === "error");
  const warnings = problems.filter((p) => p.severity === "warning");
  const tree = buildTree(plan);

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">Your folders</h2>
          <Badge variant="secondary" className="capitalize">
            {plan.template}
          </Badge>
        </div>
        <p className="text-muted-foreground text-sm text-pretty">{plan.summary}</p>
      </header>

      {errors.length > 0 ? (
        <Alert variant="destructive">
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {errors.map((problem, i) => (
                <li key={i}>{problem.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <ul className="text-sm">
        {tree.map((node) => (
          <Fragment key={node.path}>
            <FolderRow node={node} />
          </Fragment>
        ))}
      </ul>

      {tree.some((node) => node.existing) ? (
        <p className="text-muted-foreground text-xs text-pretty">
          Folders marked <span className="font-medium">yours</span> are already
          in your mailbox and are being kept as they are. Nothing you made is
          renamed or removed &mdash; Mailsort cannot delete a folder.
        </p>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-sm font-medium">
          Anything uncertain goes to{" "}
          <span className="font-mono text-xs">{plan.review_folder}</span>
        </h3>
        <p className="text-muted-foreground text-sm">
          Nothing is ever deleted. You can undo any move, one at a time or all
          at once.
        </p>
      </section>

      {plan.rules.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-medium">
            Always-follow rules ({plan.rules.length})
          </h3>
          <ul className="space-y-2">
            {plan.rules.map((rule, i) => (
              <li key={i} className="text-sm">
                <span className="font-medium">{rule.name}</span>
                <span className="text-muted-foreground">
                  {" "}
                  &rarr; {rule.folder_path}
                </span>
                <p className="text-muted-foreground text-xs">
                  {rule.conditions
                    .map((c) => `${c.field.replace(/_/g, " ")} ${c.op.replace(/_/g, " ")} ${c.value}`)
                    .join(rule.match === "all" ? " and " : " or ")}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {warnings.length > 0 ? (
        <ul className="text-muted-foreground space-y-1 text-xs">
          {warnings.map((problem, i) => (
            <li key={i}>Note: {problem.message}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface TreeNode {
  path: string;
  name: string;
  depth: number;
  description: string;
  examples: string[];
  existing: boolean;
}

function FolderRow({ node }: { node: TreeNode }) {
  return (
    <li
      className="border-border flex flex-wrap items-baseline gap-x-2 border-b py-2.5 last:border-0"
      style={{ paddingLeft: `${node.depth * 1.25}rem` }}
    >
      <span className="font-medium">{node.name}</span>
      {node.existing ? (
        <span className="text-muted-foreground text-[11px]">yours</span>
      ) : null}
      <span className="text-muted-foreground text-xs">{node.description}</span>
      {node.examples.length > 0 ? (
        <span className="text-muted-foreground w-full font-mono text-[11px]">
          {node.examples.slice(0, 4).join(" · ")}
        </span>
      ) : null}
    </li>
  );
}

/** Sorted so children follow their parent, which is how a mailbox displays. */
function buildTree(plan: OrganizationPlan): TreeNode[] {
  return [...plan.folders]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((folder) => {
      const segments = folder.path.split("/").filter(Boolean);
      return {
        path: folder.path,
        name: segments[segments.length - 1] ?? folder.path,
        depth: Math.max(0, segments.length - 1),
        description: folder.description,
        examples: folder.examples,
        existing: folder.existing ?? false,
      };
    });
}
