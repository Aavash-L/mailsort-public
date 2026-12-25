import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { comparablePath } from "@/lib/providers/path";
import { overrideSenderFromCorrection } from "@/lib/classification/sender-cache";
import { ruleFromCorrection } from "@/lib/classification/rules";
import type { ChangeSummary } from "@/lib/sorting/delta";
import type { Correction, EmailDecision, Folder, Mailbox } from "@/lib/db/types";

/**
 * The learning loop.
 *
 * When someone moves a message we filed, that is the strongest signal we will
 * ever get. We log it, correct the sender cache immediately, and offer to turn
 * it into a rule — but we never create the rule on our own. Silently changing
 * behaviour because of one drag-and-drop is how an assistant stops feeling
 * predictable.
 */

export interface DetectedCorrection {
  decisionId: string;
  messageId: string;
  senderEmail: string | null;
  fromPath: string | null;
  toPath: string;
}

/**
 * Compares what the provider now says about a message against where we put
 * it. Called from the delta sweep, so a move made in the mail client is
 * noticed without the user telling us.
 */
export async function detectCorrections(params: {
  mailbox: Mailbox;
  changes: ChangeSummary[];
}): Promise<DetectedCorrection[]> {
  const { mailbox, changes } = params;
  const moved = changes.filter((c) => c.changeType === "moved");
  if (moved.length === 0) return [];

  const db = createAdminSupabase();

  const { data: decisions } = await db
    .from("email_decisions")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .in(
      "provider_message_id",
      moved.map((c) => c.messageId),
    )
    .in("status", ["applied", "review"])
    .returns<EmailDecision[]>();

  if (!decisions?.length) return [];

  const { data: folders } = await db
    .from("folders")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .returns<Folder[]>();

  const pathByProviderId = new Map(
    (folders ?? [])
      .filter((f) => f.provider_folder_id)
      .map((f) => [f.provider_folder_id!, f.path] as const),
  );
  const decisionByMessage = new Map(
    decisions.map((d) => [d.provider_message_id, d] as const),
  );

  const detected: DetectedCorrection[] = [];

  for (const change of moved) {
    const decision = decisionByMessage.get(change.messageId);
    if (!decision?.to_folder_path) continue;

    // Where does the provider say it is now? Ignore system labels: a message
    // being marked read is not a correction.
    const currentPaths = change.folderIds
      .map((id) => pathByProviderId.get(id))
      .filter((path): path is string => !!path);

    if (currentPaths.length === 0) continue;

    const stillWhereWePutIt = currentPaths.some(
      (path) => comparablePath(path) === comparablePath(decision.to_folder_path!),
    );
    if (stillWhereWePutIt) continue;

    const destination = currentPaths[0]!;
    detected.push({
      decisionId: decision.id,
      messageId: change.messageId,
      senderEmail: decision.sender_email,
      fromPath: decision.to_folder_path,
      toPath: destination,
    });
  }

  for (const correction of detected) {
    await recordCorrection({
      mailbox,
      correction,
      detectedVia: "sync",
    });
  }

  return detected;
}

export async function recordCorrection(params: {
  mailbox: Mailbox;
  correction: DetectedCorrection;
  detectedVia: "app" | "sync";
}): Promise<Correction | null> {
  const db = createAdminSupabase();
  const { mailbox, correction } = params;

  const senderEmail = correction.senderEmail?.toLowerCase() ?? null;
  const senderDomain = senderEmail?.split("@")[1] ?? null;

  const { data, error } = await db
    .from("corrections")
    .insert({
      org_id: mailbox.org_id,
      mailbox_id: mailbox.id,
      decision_id: correction.decisionId,
      provider_message_id: correction.messageId,
      sender_email: senderEmail,
      sender_domain: senderDomain,
      from_folder_path: correction.fromPath,
      to_folder_path: correction.toPath,
      detected_via: params.detectedVia,
    })
    .select("*")
    .single<Correction>();

  if (error) {
    console.error("[corrections] could not record", error.message);
    return null;
  }

  // Correct the cache straight away. The prompt to make it a rule is about
  // *future* senders like this one; this message's sender is already settled.
  if (senderEmail && senderDomain) {
    await overrideSenderFromCorrection({
      orgId: mailbox.org_id,
      mailboxId: mailbox.id,
      senderEmail,
      senderDomain,
      folderPath: correction.toPath,
    });
  }

  await recordAudit({
    orgId: mailbox.org_id,
    actorType: params.detectedVia === "sync" ? "system" : "user",
    action: "correction.recorded",
    targetType: "correction",
    targetId: data.id,
    metadata: {
      mailbox_id: mailbox.id,
      from: correction.fromPath,
      to: correction.toPath,
    },
  });

  return data;
}

/**
 * The one-tap "always do this for this sender". Explicit by design: we prompt,
 * the user agrees, and only then does behaviour change.
 */
export async function promoteCorrectionToRule(params: {
  correctionId: string;
  actorUserId: string;
  request?: Request;
}): Promise<{ ruleId: string } | { error: string }> {
  const db = createAdminSupabase();

  const { data: correction } = await db
    .from("corrections")
    .select("*")
    .eq("id", params.correctionId)
    .maybeSingle<Correction>();

  if (!correction) return { error: "That correction no longer exists" };
  if (correction.rule_id) return { ruleId: correction.rule_id };
  if (!correction.sender_email) {
    return { error: "We do not know who sent that message" };
  }

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", correction.mailbox_id)
    .maybeSingle<Mailbox>();
  if (!mailbox) return { error: "That mailbox no longer exists" };

  const draft = ruleFromCorrection({
    orgId: mailbox.org_id,
    mailboxId: mailbox.id,
    userId: params.actorUserId,
    senderEmail: correction.sender_email,
    folderPath: correction.to_folder_path,
  });

  const { data: rule, error } = await db
    .from("rules")
    .insert(draft)
    .select("id")
    .single<{ id: string }>();

  if (error || !rule) {
    return { error: error?.message ?? "Could not save that rule" };
  }

  await db
    .from("corrections")
    .update({ rule_id: rule.id, prompted: true })
    .eq("id", correction.id);

  await recordAudit({
    orgId: mailbox.org_id,
    actorUserId: params.actorUserId,
    action: "rule.learned",
    targetType: "rule",
    targetId: rule.id,
    metadata: {
      sender: correction.sender_email,
      folder: correction.to_folder_path,
    },
    request: params.request,
  });

  return { ruleId: rule.id };
}

export async function dismissCorrection(correctionId: string): Promise<void> {
  const db = createAdminSupabase();
  await db
    .from("corrections")
    .update({ dismissed: true, prompted: true })
    .eq("id", correctionId);
}

/** Corrections worth showing the user a prompt for. */
export async function pendingPrompts(
  mailboxId: string,
  limit = 5,
): Promise<Correction[]> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("corrections")
    .select("*")
    .eq("mailbox_id", mailboxId)
    .eq("prompted", false)
    .eq("dismissed", false)
    .is("rule_id", null)
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<Correction[]>();
  return data ?? [];
}
