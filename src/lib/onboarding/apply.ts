import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { ensureFolder } from "@/lib/classification/execute";
import { comparablePath, normalizePath } from "@/lib/providers/path";
import { planFolderPaths, planIsConfirmable, validatePlan } from "./plan";
import { maxFolders } from "@/lib/billing/plans";
import { billingFor } from "@/lib/billing/stripe";
import type { OrganizationPlan, PlanRule } from "./plan";
import type { MailAdapter } from "@/lib/providers/types";
import type { Folder, Mailbox, RuleConditions } from "@/lib/db/types";

/**
 * Confirmation. Everything here is idempotent: a retry after a partial failure
 * picks up where it left off rather than creating a second set of folders.
 */

export interface ApplyResult {
  foldersCreated: number;
  foldersReused: number;
  rulesCreated: number;
  reviewFolderId: string;
  folderPaths: string[];
}

export async function applyPlan(params: {
  mailbox: Mailbox;
  adapter: MailAdapter;
  plan: OrganizationPlan;
  actorUserId: string;
  request?: Request;
}): Promise<ApplyResult> {
  const { mailbox, adapter, plan } = params;

  const billing = await billingFor(mailbox.org_id);
  const ceiling = maxFolders(billing?.plan);

  if (!planIsConfirmable(plan, { maxFolders: ceiling })) {
    const errors = validatePlan(plan, { maxFolders: ceiling })
      .filter((p) => p.severity === "error")
      .map((p) => p.message);
    throw new Error(`This plan cannot be applied yet:\n${errors.join("\n")}`);
  }

  const db = createAdminSupabase();

  // --- folders --------------------------------------------------------------
  const before = await adapter.listFolders();
  const existingKeys = new Set(before.map((f) => comparablePath(f.path)));

  const created: Folder[] = [];
  let reused = 0;

  // planFolderPaths is ordered shallowest-first, so a parent always exists
  // before the child that needs it.
  for (const path of planFolderPaths(plan)) {
    const wasThere = existingKeys.has(comparablePath(path));
    const folder = await ensureFolder({
      mailbox,
      adapter,
      path,
      createdByAi: !wasThere,
    });
    if (wasThere) reused++;
    created.push(folder);

    /**
     * The description shown next to this folder during setup has now been
     * read and approved — or edited — by its owner, so it becomes the
     * folder's meaning and is never overwritten by a later re-reading.
     */
    const planned = plan.folders.find(
      (candidate) => comparablePath(candidate.path) === comparablePath(path),
    );
    if (planned?.description) {
      await db.from("folder_profiles").upsert(
        {
          org_id: mailbox.org_id,
          mailbox_id: mailbox.id,
          folder_id: folder.id,
          description: planned.description.slice(0, 200),
          top_domains: planned.examples ?? [],
          sample_count: 0,
          confirmed_by_user: true,
          learned_at: new Date().toISOString(),
        },
        { onConflict: "folder_id" },
      );
    }
  }

  const reviewPath = normalizePath(plan.review_folder);
  const review = created.find(
    (f) => comparablePath(f.path) === comparablePath(reviewPath),
  );
  if (!review) {
    throw new Error("The review folder was not created");
  }

  await db
    .from("folders")
    .update({ kind: "review" })
    .eq("id", review.id);

  // --- rules ----------------------------------------------------------------
  const pathToFolder = new Map(
    created.map((f) => [comparablePath(f.path), f] as const),
  );

  let rulesCreated = 0;
  for (const [index, rule] of plan.rules.entries()) {
    const target = pathToFolder.get(comparablePath(rule.folder_path));
    if (!target) continue;

    const { error } = await db.from("rules").insert({
      org_id: mailbox.org_id,
      mailbox_id: mailbox.id,
      scope: "mailbox",
      name: rule.name,
      description: `From the onboarding plan for ${mailbox.email_address}`,
      // Plan order is the user's stated priority; keep it, spaced so rules can
      // be inserted between later without renumbering.
      priority: 20 + index,
      enabled: true,
      conditions: toConditions(rule),
      action: { type: "move", folder_path: target.path },
      origin: "ai",
      created_by: params.actorUserId,
    });
    if (!error) rulesCreated++;
  }

  // --- flip it live ---------------------------------------------------------
  await db
    .from("mailboxes")
    .update({
      review_folder_id: review.id,
      onboarding_state: "confirmed",
      sort_enabled: true,
      last_error: null,
    })
    .eq("id", mailbox.id);

  await db
    .from("onboarding_sessions")
    .update({
      status: "applied",
      plan: plan as never,
      confirmed_at: new Date().toISOString(),
    })
    .eq("mailbox_id", mailbox.id);

  await recordAudit({
    orgId: mailbox.org_id,
    actorUserId: params.actorUserId,
    action: "onboarding.confirmed",
    targetType: "mailbox",
    targetId: mailbox.id,
    metadata: {
      template: plan.template,
      folders: created.length,
      folders_created: created.length - reused,
      rules: rulesCreated,
    },
    request: params.request,
  });

  return {
    foldersCreated: created.length - reused,
    foldersReused: reused,
    rulesCreated,
    reviewFolderId: review.id,
    folderPaths: created.map((f) => f.path),
  };
}

/** Plan rules use a friendlier shape than the rules engine's storage form. */
export function toConditions(rule: PlanRule): RuleConditions {
  return {
    match: rule.match,
    conditions: rule.conditions.map((condition) => ({
      field: condition.field,
      op: condition.op,
      value:
        condition.op === "in"
          ? condition.value.split(",").map((v) => v.trim()).filter(Boolean)
          : condition.value,
    })),
  };
}
