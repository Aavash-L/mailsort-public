import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";

/**
 * What the model costs us, tracked separately from what a customer is
 * charged. A customer's unit is an email sorted; this is the bill behind it,
 * and the two must never be confused — a message settled by a rule costs us
 * nothing and still spends a unit, and a folder profiled costs us money and
 * spends none.
 *
 * Every call is recorded: classification, the setup chat, rule editing, and
 * folder profiling. Work that spent tokens and then failed is recorded too,
 * because the money went whether or not the answer arrived.
 *
 * Costs are held in micros (millionths of a dollar) so a single Haiku call —
 * about 1,060 micros — is an integer rather than a rounding error.
 */

export type AiSpendKind = "classification" | "conversation" | "profiling";

/** Dollars per million tokens, from the published prices. */
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-4-5": { input: 1, output: 5 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-opus-5": { input: 5, output: 25 },
};

/** Unknown model: price it as the dearest we use, never as free. */
const FALLBACK = { input: 5, output: 25 };

export function costMicros(params: {
  model: string;
  inputTokens: number;
  outputTokens: number;
}): number {
  const price = PRICES[params.model] ?? FALLBACK;
  const dollars =
    (params.inputTokens / 1_000_000) * price.input +
    (params.outputTokens / 1_000_000) * price.output;
  return Math.round(dollars * 1_000_000);
}

/**
 * What a call is expected to cost, used to hold spend before it happens.
 * Deliberately generous: a hold that is too small lets a burst of concurrent
 * calls through a ceiling, and the reconciliation afterwards gives back
 * whatever was not spent.
 */
export const ESTIMATES: Record<AiSpendKind, number> = {
  // Measured: ~$0.00106 a classification. Rounded up.
  classification: 1_500,
  // Measured: ~$0.00515 a conversational turn on Sonnet. Rounded up.
  conversation: 8_000,
  // A folder profile is ~600 tokens in, ~40 out on Haiku.
  profiling: 1_200,
};

export interface SpendRecord {
  orgId: string | null;
  mailboxId?: string | null;
  kind: AiSpendKind;
  model: string;
  inputTokens: number;
  outputTokens: number;
  succeeded?: boolean;
}

/**
 * Writes one line to the ledger. Never throws: losing a cost record is worth
 * a log line, not a failed sort.
 */
export async function recordAiSpend(record: SpendRecord): Promise<number> {
  const cost = costMicros({
    model: record.model,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
  });

  try {
    await createAdminSupabase().from("ai_spend").insert({
      org_id: record.orgId,
      mailbox_id: record.mailboxId ?? null,
      kind: record.kind,
      model: record.model,
      input_tokens: record.inputTokens,
      output_tokens: record.outputTokens,
      cost_micros: cost,
      succeeded: record.succeeded ?? true,
    });
  } catch (error) {
    console.error("[ai spend] could not record", record.kind, error);
  }
  return cost;
}

/** Usage as the SDK reports it, in whichever shape the call returned. */
export function tokensFrom(usage: unknown): { inputTokens: number; outputTokens: number } {
  const value = (usage ?? {}) as {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  return {
    // Cached input is billed at a lower rate, but counting it at full price
    // errs towards over-reporting our own cost, which is the safe direction.
    inputTokens:
      (value.input_tokens ?? 0) +
      (value.cache_read_input_tokens ?? 0) +
      (value.cache_creation_input_tokens ?? 0),
    outputTokens: value.output_tokens ?? 0,
  };
}
