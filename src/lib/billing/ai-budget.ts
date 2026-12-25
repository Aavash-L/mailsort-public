import "server-only";

import { NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { aiQuotaFor, planFor } from "./plans";
import { currentBilling } from "./stripe";
import type { QuotaState } from "./plans";

/**
 * What it costs to let someone talk to the model.
 *
 * Sorting is self-limiting: it needs mail to arrive, and the plan caps how
 * much of it we sort. The conversational endpoints have no such floor —
 * nothing stopped a signed-in account from calling the rule editor in a loop.
 * Each call is a Sonnet request with thinking on, measured at ~2,650 cached
 * input and ~290 output tokens, roughly half a cent.
 *
 * Two limits, because they stop different things. The burst limit catches a
 * runaway loop or a stuck retry within seconds. The allowance caps what a
 * determined account can spend over a month, and is sized against what the
 * plan charges.
 */

/** Generous for a person typing, immediate against a script. */
export const BURST_LIMIT = 10;
export const BURST_WINDOW_SECONDS = 60;

export interface BudgetVerdict {
  allowed: boolean;
  reason?: string;
  /** Set when a burst limit is what stopped it, so the UI can say "wait". */
  retryAfterSeconds?: number;
  quota: QuotaState;
}

/**
 * Takes one AI request from the budget, or explains why it cannot.
 *
 * Charges before the model call rather than after. A request that fails
 * halfway still cost us the tokens, and billing a failure is fairer than
 * handing out a free retry loop to anything that can make calls fail.
 */
export async function consumeAiRequest(params: {
  orgId: string;
  userId: string;
}): Promise<BudgetVerdict> {
  const db = createAdminSupabase();
  const billing = await currentBilling(params.orgId);
  const quota = aiQuotaFor({
    plan: billing?.plan ?? "free",
    requestsInPeriod: billing?.ai_requests_in_period ?? 0,
    requestsLifetime: billing?.ai_requests_lifetime ?? 0,
    seats: billing?.seats ?? 1,
  });

  if (quota.exhausted) {
    return {
      allowed: false,
      quota,
      reason:
        quota.kind === "lifetime"
          ? `You have used all ${quota.limit} AI requests on the free plan. ` +
            "Upgrade for a monthly allowance — your folders and rules stay as they are."
          : `You have used all ${quota.limit} AI requests this month. ` +
            "The allowance refills when your billing period rolls over.",
    };
  }

  // Per user, not per org: one person looping should not lock out their
  // colleagues, and the org-wide spend is what the allowance is for.
  const { data: burst } = await db.rpc("consume_rate_limit", {
    p_key: `ai:${params.userId}`,
    p_window_seconds: BURST_WINDOW_SECONDS,
    p_limit: BURST_LIMIT,
  });

  const window = burst?.[0];
  if (window && !window.allowed) {
    const wait = Math.max(
      1,
      Math.ceil((new Date(window.resets_at).getTime() - Date.now()) / 1000),
    );
    return {
      allowed: false,
      quota,
      retryAfterSeconds: wait,
      reason: `That is a lot of changes at once. Try again in ${wait} second${
        wait === 1 ? "" : "s"
      }.`,
    };
  }

  // Both counters move: the lifetime one is what the free plan spends, the
  // period one is what a paid plan spends, and which of them binds is the
  // plan's business rather than this function's.
  const { error } = await db.rpc("increment_ai_requests", {
    p_org_id: params.orgId,
  });
  if (error) throw new Error(`Could not record AI usage: ${error.message}`);

  return { allowed: true, quota };
}

/** The 429/402 an API route should return when the budget says no. */
export function budgetRefusal(verdict: BudgetVerdict): NextResponse {
  const headers = verdict.retryAfterSeconds
    ? { "Retry-After": String(verdict.retryAfterSeconds) }
    : undefined;

  return NextResponse.json(
    { error: verdict.reason, quota: verdict.quota },
    // 429 is "slow down"; 402 is "this needs a bigger plan". The difference
    // matters to the person reading it.
    { status: verdict.retryAfterSeconds ? 429 : 402, headers },
  );
}

/** What the billing page shows, without spending anything. */
export async function aiBudgetFor(orgId: string): Promise<QuotaState> {
  const billing = await currentBilling(orgId);
  return aiQuotaFor({
    plan: billing?.plan ?? "free",
    requestsInPeriod: billing?.ai_requests_in_period ?? 0,
    requestsLifetime: billing?.ai_requests_lifetime ?? 0,
    seats: billing?.seats ?? 1,
  });
}

/** Unused allowance is not a refund, but a failed call should not be charged. */
export async function refundAiRequest(orgId: string): Promise<void> {
  const db = createAdminSupabase();
  await db.rpc("increment_ai_requests", { p_org_id: orgId, p_delta: -1 });
}

export { planFor };
