import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { ESTIMATES, recordAiSpend, tokensFrom, type AiSpendKind } from "./ai-spend";

/**
 * A daily ceiling on what the model may cost, per organisation and across
 * everything. This is a blast radius control, not a pricing feature: a bug
 * that classifies the same mailbox in a loop, or one person connecting a
 * mailbox with a hundred thousand messages, should cost a bounded amount.
 *
 * Deliberately distinct from a customer's quota. A quota is the allowance
 * they bought and it pauses their sorting until it renews; a ceiling is our
 * own safety net and pauses the work until tomorrow. They read differently to
 * the user because they mean different things.
 *
 * Spend is held before a call and reconciled after, so a hundred concurrent
 * requests cannot each read "under the ceiling" and then all go through.
 */

export class SpendCeilingError extends Error {
  constructor(readonly scope: "org" | "global") {
    super(
      scope === "org"
        ? "This workspace has reached today's AI spending limit. Sorting resumes tomorrow."
        : "Mailsort has reached today's overall AI spending limit. Sorting resumes shortly.",
    );
    this.name = "SpendCeilingError";
  }
}

/** Dollars a day, per org and overall. Unset means no ceiling. */
export function ceilings(): { orgMicros: number | null; globalMicros: number | null } {
  const org = Number(process.env.AI_DAILY_ORG_LIMIT_USD);
  const global = Number(process.env.AI_DAILY_GLOBAL_LIMIT_USD);
  return {
    orgMicros: Number.isFinite(org) && org > 0 ? Math.round(org * 1_000_000) : null,
    globalMicros: Number.isFinite(global) && global > 0 ? Math.round(global * 1_000_000) : null,
  };
}

export interface SpendContext {
  orgId: string;
  mailboxId?: string | null;
  kind: AiSpendKind;
  model: string;
  /** Override the default hold, for a call known to be larger than usual. */
  estimateMicros?: number;
}

/**
 * Runs a model call inside the ceiling.
 *
 * Throws SpendCeilingError *before* the call when the ceiling is reached, so
 * nothing is spent. Afterwards the hold is replaced by what the call actually
 * cost — including when it threw, because the tokens were still spent.
 */
export async function withSpendCeiling<T extends { usage?: unknown }>(
  context: SpendContext,
  call: () => Promise<T>,
): Promise<T> {
  const db = createAdminSupabase();
  const limits = ceilings();
  const hold = context.estimateMicros ?? ESTIMATES[context.kind];

  const { data: verdict, error } = await db.rpc("reserve_ai_spend", {
    p_org_id: context.orgId,
    p_micros: hold,
    p_org_cap: limits.orgMicros,
    p_global_cap: limits.globalMicros,
  });

  // A ceiling that cannot be read must not stop the product working; it is a
  // safety net, and the ledger still records what was spent.
  if (error) {
    console.error("[ai ceiling] could not reserve", error.message);
    return call();
  }
  if (verdict === "org_limit") throw new SpendCeilingError("org");
  if (verdict === "global_limit") throw new SpendCeilingError("global");

  let actual = 0;
  try {
    const response = await call();
    actual = await recordAiSpend({
      orgId: context.orgId,
      mailboxId: context.mailboxId,
      kind: context.kind,
      model: context.model,
      ...tokensFrom(response.usage),
    });
    return response;
  } catch (failure) {
    // The call may have failed after the tokens were charged. We cannot know
    // how many, so the hold stands as the cost: over-counting our own spend
    // is the safe direction for a ceiling.
    actual = hold;
    await recordAiSpend({
      orgId: context.orgId,
      mailboxId: context.mailboxId,
      kind: context.kind,
      model: context.model,
      inputTokens: 0,
      outputTokens: 0,
      succeeded: false,
    });
    throw failure;
  } finally {
    const { error: settleError } = await db.rpc("settle_ai_spend", {
      p_org_id: context.orgId,
      p_reserved: hold,
      p_actual: actual,
    });
    if (settleError) {
      console.error("[ai ceiling] could not settle", settleError.message);
    }
  }
}

export interface SpendToday {
  orgMicros: number;
  globalMicros: number;
  orgCapMicros: number | null;
  globalCapMicros: number | null;
}

/** Today's spend against the ceilings, for the admin page. */
export async function spendToday(orgId?: string): Promise<SpendToday> {
  const db = createAdminSupabase();
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await db
    .from("ai_spend_daily")
    .select("org_id,reserved_micros,spent_micros")
    .eq("day", today)
    .returns<Array<{ org_id: string; reserved_micros: number; spent_micros: number }>>();

  const rows = data ?? [];
  const global = rows.find((row) => row.org_id === GLOBAL_ROW);
  const org = orgId ? rows.find((row) => row.org_id === orgId) : undefined;
  const limits = ceilings();

  return {
    orgMicros: Number(org?.spent_micros ?? 0),
    globalMicros: Number(global?.spent_micros ?? 0),
    orgCapMicros: limits.orgMicros,
    globalCapMicros: limits.globalMicros,
  };
}

/** The row that holds everybody's spend rather than one organisation's. */
export const GLOBAL_ROW = "00000000-0000-0000-0000-000000000000";
