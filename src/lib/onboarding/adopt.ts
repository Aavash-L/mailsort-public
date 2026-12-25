import "server-only";

import { normalizePath } from "@/lib/providers/path";
import { profilesForMailbox } from "@/lib/folders/profile";
import type { OrganizationPlan } from "./plan";
import type { ExistingFolder } from "./scan";

/**
 * "Use the folders I already have."
 *
 * Somebody who has spent years building a folder tree does not want a fresh
 * structure proposed at them; they want their own one used. This turns what
 * is already in the mailbox into a plan, so the rest of setup — review,
 * approval, backfill — runs exactly as it does for a proposed structure.
 *
 * Nothing here creates, renames or merges anything. Every folder in the plan
 * is marked `existing`, so applying it only records what is already there.
 * The single exception is the review folder, which has to exist somewhere for
 * uncertain mail to go, and is only created if the mailbox has nothing like it.
 */

/**
 * Below this, a mailbox has no structure worth adopting and the proposal
 * flow is the better answer. The brief's number.
 */
export const ADOPT_THRESHOLD = 5;

export function hasStructureWorthKeeping(folders: ExistingFolder[]): boolean {
  return folders.length >= ADOPT_THRESHOLD;
}

/** Names a person might already use for "things I need to look at". */
const REVIEW_LIKE = /^(review|to ?review|needs? ?review|unsorted|triage|check)$/i;

export async function adoptExistingPlan(params: {
  mailboxId: string;
  existingFolders: ExistingFolder[];
  /** Ordered domains per folder, used when no learned line exists yet. */
  maxFolders?: number | null;
}): Promise<OrganizationPlan> {
  const profiles = await profilesForMailbox(params.mailboxId);

  // Busiest first: the folders someone actually uses lead the list.
  const ordered = [...params.existingFolders].sort(
    (a, b) => (b.messageCount ?? 0) - (a.messageCount ?? 0),
  );
  const capped =
    params.maxFolders != null ? ordered.slice(0, Math.max(1, params.maxFolders - 1)) : ordered;

  const existingReview = capped.find((folder) => REVIEW_LIKE.test(lastSegment(folder.path)));
  const reviewPath = existingReview ? normalizePath(existingReview.path) : "Review";

  const folders = capped.map((folder) => {
    const profile = profiles.get(folder.path);
    return {
      path: normalizePath(folder.path),
      description:
        profile?.description ??
        (folder.messageCount
          ? `Your folder, with ${folder.messageCount} messages already in it.`
          : "Your folder."),
      examples: profile?.topDomains?.slice(0, 5) ?? [],
      // The whole point: these are theirs and are being kept as they are.
      existing: true,
    };
  });

  if (!existingReview) {
    folders.push({
      path: reviewPath,
      description: "Anything Mailsort is not sure about waits here for you.",
      examples: [],
      existing: false,
    });
  }

  return {
    version: 1,
    template: "custom",
    summary:
      `Keeping the ${capped.length} folder${capped.length === 1 ? "" : "s"} you already have` +
      (existingReview ? "." : `, plus ${reviewPath} for anything uncertain.`),
    folders,
    rules: [],
    review_folder: reviewPath,
  };
}

function lastSegment(path: string): string {
  const segments = normalizePath(path).split("/");
  return segments[segments.length - 1] ?? path;
}
