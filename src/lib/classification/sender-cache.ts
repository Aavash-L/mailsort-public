import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { comparablePath } from "@/lib/providers/path";
import type { DecisionSource, SenderCacheEntry } from "@/lib/db/types";

/**
 * The cheapest stage in the pipeline. Most mailboxes are dominated by a few
 * dozen repeat senders; once we have understood one with high confidence,
 * every later message from that address skips the model entirely.
 */

/** Only reuse a decision we were genuinely sure about. */
export const CACHE_MIN_CONFIDENCE = 0.85;

export interface CachedDecision {
  folderPath: string;
  confidence: number;
  decidedBy: DecisionSource;
  hitCount: number;
}

export async function lookupSender(params: {
  mailboxId: string;
  senderEmail: string;
  minConfidence?: number;
}): Promise<CachedDecision | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("sender_cache")
    .select("*")
    .eq("mailbox_id", params.mailboxId)
    .eq("sender_email", params.senderEmail.toLowerCase())
    .maybeSingle<SenderCacheEntry>();

  if (!data) return null;

  /**
   * A sender who files to more than one place tells us nothing, and acting on
   * them turns the classifier off for their mail entirely. Fall through to
   * the model, which can read the subject.
   */
  if (data.conflicted) return null;

  const floor = params.minConfidence ?? CACHE_MIN_CONFIDENCE;
  if (data.confidence < floor) return null;

  return {
    folderPath: data.folder_path,
    confidence: data.confidence,
    decidedBy: data.decided_by,
    hitCount: data.hit_count,
  };
}

export async function recordCacheHit(params: {
  mailboxId: string;
  senderEmail: string;
}): Promise<void> {
  const db = createAdminSupabase();
  const email = params.senderEmail.toLowerCase();

  const { data } = await db
    .from("sender_cache")
    .select("hit_count")
    .eq("mailbox_id", params.mailboxId)
    .eq("sender_email", email)
    .maybeSingle<{ hit_count: number }>();

  await db
    .from("sender_cache")
    .update({
      hit_count: (data?.hit_count ?? 0) + 1,
      last_used_at: new Date().toISOString(),
    })
    .eq("mailbox_id", params.mailboxId)
    .eq("sender_email", email);
}

export async function rememberSender(params: {
  orgId: string;
  mailboxId: string;
  senderEmail: string;
  senderDomain: string;
  folderPath: string;
  folderId?: string | null;
  confidence: number;
  decidedBy: DecisionSource;
}): Promise<void> {
  const db = createAdminSupabase();
  const senderEmail = params.senderEmail.toLowerCase();

  const { data: existing } = await db
    .from("sender_cache")
    .select("folder_path,conflicted")
    .eq("mailbox_id", params.mailboxId)
    .eq("sender_email", senderEmail)
    .maybeSingle<{ folder_path: string; conflicted: boolean }>();

  /**
   * Filing this sender somewhere new means they are not a one-folder sender,
   * and the cache must stop answering for them. Overwriting instead — which
   * is what this used to do — makes the most recent message decide where all
   * of their future mail goes.
   */
  const conflicted =
    existing?.conflicted === true ||
    (!!existing &&
      comparablePath(existing.folder_path) !==
        comparablePath(params.folderPath));

  await db.from("sender_cache").upsert(
    {
      org_id: params.orgId,
      mailbox_id: params.mailboxId,
      sender_email: senderEmail,
      sender_domain: params.senderDomain.toLowerCase(),
      folder_path: params.folderPath,
      folder_id: params.folderId ?? null,
      confidence: params.confidence,
      decided_by: params.decidedBy,
      conflicted,
      last_used_at: new Date().toISOString(),
    },
    { onConflict: "mailbox_id,sender_email" },
  );
}

/**
 * A correction is the strongest signal there is: the user personally moved
 * this sender's mail somewhere else. Overwrite whatever we thought, at full
 * confidence, so the very next message goes to the right place.
 */
export async function overrideSenderFromCorrection(params: {
  orgId: string;
  mailboxId: string;
  senderEmail: string;
  senderDomain: string;
  folderPath: string;
  folderId?: string | null;
}): Promise<void> {
  await rememberSender({
    ...params,
    confidence: 1,
    decidedBy: "manual",
  });
}

export async function forgetSender(params: {
  mailboxId: string;
  senderEmail: string;
}): Promise<void> {
  const db = createAdminSupabase();
  await db
    .from("sender_cache")
    .delete()
    .eq("mailbox_id", params.mailboxId)
    .eq("sender_email", params.senderEmail.toLowerCase());
}

/** How many messages we have already filed from this sender. */
export async function countSenderObservations(params: {
  mailboxId: string;
  senderEmail: string;
}): Promise<number> {
  const db = createAdminSupabase();
  const { count } = await db
    .from("email_decisions")
    .select("id", { count: "exact", head: true })
    .eq("mailbox_id", params.mailboxId)
    .eq("sender_email", params.senderEmail.toLowerCase());
  return count ?? 0;
}
