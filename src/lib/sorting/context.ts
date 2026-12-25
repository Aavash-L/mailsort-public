import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { comparablePath } from "@/lib/providers/path";
import { profilesForMailbox } from "@/lib/folders/profile";
import { currentBilling } from "@/lib/billing/stripe";
import type { FolderProfileSummary } from "@/lib/classification/classifier";
import type { ClassificationContext } from "@/lib/classification/types";
import type { Folder, Mailbox, Rule } from "@/lib/db/types";

/**
 * Assembles what the pipeline needs to judge a message: the folders the user
 * approved, the rules in force, and the mailbox's own thresholds.
 */
export interface SortingContext extends ClassificationContext {
  mailbox: Mailbox;
  /** Top-level folders new folders may be created under. */
  approvedRoots: string[];
  /** What each folder holds, learned from the mail already filed there. */
  folderProfiles: Map<string, FolderProfileSummary>;
  /** Keys the once-per-period quota warning to the period it belongs to. */
  usagePeriodStart: string;
}

export async function buildSortingContext(
  mailbox: Mailbox,
): Promise<SortingContext> {
  const db = createAdminSupabase();

  const [{ data: folders }, { data: rules }, folderProfiles, billing] = await Promise.all([
    db
      .from("folders")
      .select("*")
      .eq("mailbox_id", mailbox.id)
      .eq("is_active", true)
      .returns<Folder[]>(),
    // Org-wide rules apply to every mailbox; mailbox rules only to this one.
    db
      .from("rules")
      .select("*")
      .eq("org_id", mailbox.org_id)
      .eq("enabled", true)
      .or(`mailbox_id.eq.${mailbox.id},mailbox_id.is.null`)
      .returns<Rule[]>(),
    profilesForMailbox(mailbox.id),
    currentBilling(mailbox.org_id),
  ]);

  const managed = (folders ?? []).filter((f) => f.kind !== "system");
  const review = managed.find(
    (f) => f.kind === "review" || f.id === mailbox.review_folder_id,
  );
  const reviewPath = review?.path ?? "Review";

  const folderPaths = managed.map((f) => f.path);
  const approvedRoots = [
    ...new Set(
      folderPaths
        .map((path) => path.split("/")[0]?.trim())
        .filter((root): root is string => !!root)
        // Review is not a category, so it is not a root new folders may use.
        .filter((root) => comparablePath(root) !== comparablePath(reviewPath)),
    ),
  ];

  return {
    mailbox,
    mailboxId: mailbox.id,
    orgId: mailbox.org_id,
    folderPaths,
    rules: rules ?? [],
    confidenceThreshold: Number(mailbox.confidence_threshold),
    autoCreateFolders: mailbox.auto_create_folders,
    reviewFolderPath: reviewPath,
    approvedRoots,
    folderProfiles,
    usagePeriodStart: billing?.usage_period_start ?? "",
  };
}
