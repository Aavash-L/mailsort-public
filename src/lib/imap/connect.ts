import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { canConnectMailbox } from "@/lib/billing/limits";
import { PlanLimitError } from "@/lib/mailboxes/connect";
import { imapAccountId, imapPreset, type ImapPreset } from "./presets";
import { callImapService } from "./service";
import type { Mailbox } from "@/lib/db/types";

/**
 * Connecting a Yahoo (or any IMAP preset) mailbox with an app password.
 *
 * The password passes through here once, on its way to the poller, which
 * checks it against the real server before storing it encrypted. It is
 * never written, logged or returned from this side.
 */

export type ImapConnectFailure =
  | "wrong_password"
  | "imap_disabled"
  | "account_locked"
  | "unreachable"
  | "server_error"
  | "unknown_preset"
  | "no_mailbox"
  | "wrong_domain";

export class ImapConnectError extends Error {
  constructor(
    readonly reason: ImapConnectFailure,
    message: string,
  ) {
    super(message);
    this.name = "ImapConnectError";
  }
}

interface PollerConnectAnswer {
  ok: boolean;
  reason?: ImapConnectFailure;
  message?: string;
}

async function verifyWithPoller(params: {
  mailboxId: string;
  preset: ImapPreset;
  email: string;
  password: string;
}): Promise<void> {
  const text = await callImapService(
    "/v1/connect",
    JSON.stringify({
      mailboxId: params.mailboxId,
      preset: params.preset.id,
      email: params.email,
      password: params.password,
    }),
    // A slow Yahoo login plus TLS can take a while; do not cut it short.
    { timeoutMs: 45_000 },
  );
  const answer = JSON.parse(text) as PollerConnectAnswer;
  if (!answer.ok) {
    throw new ImapConnectError(
      answer.reason ?? "server_error",
      answer.message ?? "We couldn't sign in to that mailbox.",
    );
  }
}

/** Addresses the preset's server will actually accept, when it says. */
function checkDomain(preset: ImapPreset, email: string) {
  if (preset.emailDomains.length === 0) return;
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (!preset.emailDomains.includes(domain)) {
    throw new ImapConnectError(
      "wrong_domain",
      `That doesn't look like a ${preset.name} address. Use the address you sign in to ${preset.name} with.`,
    );
  }
}

export async function connectImapMailbox(params: {
  orgId: string;
  userId: string;
  presetId: string;
  email: string;
  password: string;
  request?: Request;
}): Promise<{ mailbox: Mailbox; isNew: boolean }> {
  const preset = imapPreset(params.presetId);
  if (!preset || !preset.enabled) {
    throw new ImapConnectError("unknown_preset", "That mail provider isn't available yet.");
  }
  const email = params.email.trim().toLowerCase();
  checkDomain(preset, email);

  const db = createAdminSupabase();
  const accountId = imapAccountId(preset.id, email);

  const { data: existing } = await db
    .from("mailboxes")
    .select("*")
    .eq("org_id", params.orgId)
    .eq("provider", "imap")
    .eq("provider_account_id", accountId)
    .maybeSingle<Mailbox>();

  if (!existing) {
    const verdict = await canConnectMailbox({ orgId: params.orgId, kind: "personal" });
    if (!verdict.allowed) throw new PlanLimitError(verdict.reason ?? "Your plan does not allow that");
  }

  // The poller stores the credential against a mailbox row, so the row has
  // to exist first. A new one starts as 'connecting' and is removed again if
  // the password does not work.
  let mailbox = existing;
  if (!mailbox) {
    const { data, error } = await db
      .from("mailboxes")
      .insert({
        org_id: params.orgId,
        user_id: params.userId,
        provider: "imap",
        kind: "personal",
        email_address: email,
        display_name: null,
        provider_account_id: accountId,
        scopes: [],
        status: "connecting",
      })
      .select("*")
      .single<Mailbox>();
    if (error || !data) throw new Error(`Could not save mailbox: ${error?.message ?? "unknown"}`);
    mailbox = data;
  }

  try {
    await verifyWithPoller({ mailboxId: mailbox.id, preset, email, password: params.password });
  } catch (error) {
    if (!existing) await db.from("mailboxes").delete().eq("id", mailbox.id);
    throw error;
  }

  const activated = await activate(mailbox);

  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.userId,
    action: existing ? "mailbox.reconnected" : "mailbox.connected",
    targetType: "mailbox",
    targetId: mailbox.id,
    // Never the password, not even its length.
    metadata: { provider: "imap", preset: preset.id },
    request: params.request,
  });

  return { mailbox: activated, isNew: !existing };
}

/** "Update app password" on an IMAP mailbox that already exists. */
export async function updateImapPassword(params: {
  mailbox: Mailbox;
  userId: string;
  password: string;
  request?: Request;
}): Promise<Mailbox> {
  const preset = imapPreset(params.mailbox.provider_account_id.split(":")[0] ?? "");
  if (params.mailbox.provider !== "imap" || !preset) {
    throw new ImapConnectError("no_mailbox", "That mailbox doesn't use an app password.");
  }

  await verifyWithPoller({
    mailboxId: params.mailbox.id,
    preset,
    email: params.mailbox.email_address,
    password: params.password,
  });

  const updated = await activate(params.mailbox);
  await recordAudit({
    orgId: params.mailbox.org_id,
    actorUserId: params.userId,
    action: "mailbox.reconnected",
    targetType: "mailbox",
    targetId: params.mailbox.id,
    metadata: { provider: "imap", preset: preset.id, app_password_updated: true },
    request: params.request,
  });
  return updated;
}

async function activate(mailbox: Mailbox): Promise<Mailbox> {
  const db = createAdminSupabase();
  // Sorting is deliberately not switched back on here. As with an OAuth
  // reconnect, resuming is always the person's own click.
  const { data, error } = await db
    .from("mailboxes")
    .update({
      status: "active",
      connected_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("id", mailbox.id)
    .select("*")
    .single<Mailbox>();
  if (error || !data) throw new Error(`Could not activate mailbox: ${error?.message ?? "unknown"}`);
  return data;
}
