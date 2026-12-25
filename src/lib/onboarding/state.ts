import type { OnboardingState } from "@/lib/db/types";

/**
 * A mailbox whose plan has not been approved yet. Scanning and planning count
 * too: someone who leaves after the scan still has a plan waiting, and the
 * mailbox page has nothing to show them until they approve it.
 */
export function isSetupUnfinished(state: OnboardingState): boolean {
  return state === "pending" || state === "scanning" || state === "planning";
}
