import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import type { QuotaState } from "./plans";

/**
 * One counted unit per email that receives a decision — filed, sent to
 * review, or deliberately left alone — whichever stage reached it. A rule and
 * the sender cache cost the customer exactly what the model costs them,
 * because the promise is about mail sorted, not about how it was worked out.
 *
 * Not counted: a scan that proposes a plan, a failure, a retry of something
 * already decided, or an undo.
 *
 * The shape is reserve -> commit. A unit is held before any mail moves and
 * becomes a count only when the decision is durably recorded, in the same
 * transaction as the decision itself. Anything else would let two workers
 * spend the last unit, or move somebody's mail without charging for it.
 */

export interface DecisionRecord {
  org_id: string;
  mailbox_id: string;
  provider_message_id: string;
  provider_thread_id: string | null;
  sender_email: string | null;
  sender_domain: string | null;
  subject: string | null;
  received_at: string;
  from_folder_path: string | null;
  from_provider_ids: string[];
  to_folder_path: string | null;
  to_folder_id: string | null;
  suggested_path: string | null;
  source: string;
  rule_id: string | null;
  confidence: number | null;
  reason: string | null;
  status: string;
  batch_id: string | null;
  applied_at: string | null;
  error: string | null;
}

export interface CommitResult {
  decisionId: string;
  /** True when this call is what spent the customer's unit. */
  counted: boolean;
}

/**
 * Holds one unit. False means the allowance is spent and nothing should be
 * fetched, classified or moved for this message.
 */
export async function reserveSortingUnit(params: {
  orgId: string;
  quota: QuotaState;
}): Promise<boolean> {
  const { data, error } = await createAdminSupabase().rpc("reserve_sorting_unit", {
    p_org_id: params.orgId,
    p_limit: params.quota.limit,
    p_lifetime: params.quota.kind === "lifetime",
  });
  if (error) throw new Error(`Could not reserve a sorting unit: ${error.message}`);
  return data === true;
}

/** Gives a held unit back, for a decision that never happened. */
export async function releaseSortingUnit(orgId: string): Promise<void> {
  const { error } = await createAdminSupabase().rpc("release_sorting_unit", {
    p_org_id: orgId,
  });
  // Losing a release costs the customer a unit of allowance, which is worth a
  // log line but never worth failing the sort that already succeeded.
  if (error) console.error("[metering] could not release a unit", orgId, error.message);
}

/** Records the decision and, if it settles the message, spends the held unit. */
export async function commitDecision(record: DecisionRecord): Promise<CommitResult> {
  const { data, error } = await createAdminSupabase().rpc("commit_sorting_decision", {
    p_decision: record as unknown as Record<string, unknown>,
  });
  if (error || !data?.[0]) {
    throw new Error(`Could not record decision: ${error?.message ?? "no row returned"}`);
  }
  return { decisionId: data[0].decision_id, counted: data[0].counted };
}
