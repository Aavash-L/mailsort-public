import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { saveMailboxTokens } from "@/lib/crypto/token-vault";
import { recordAudit } from "@/lib/audit";
import { forgetImapSession } from "@/lib/imap/service";
import { canConnectMailbox } from "@/lib/billing/limits";
import { OAuthError, PROVIDER_TO_MAIL } from "@/lib/oauth/providers";
import type { OAuthProviderId, TokenResponse, VerifiedIdentity } from "@/lib/oauth/providers";
import type { Mailbox, MailboxKind } from "@/lib/db/types";

export interface ConnectMailboxInput {
  orgId: string;
  userId: string;
  provider: OAuthProviderId;
  identity: VerifiedIdentity;
  tokens: TokenResponse;
  kind?: MailboxKind;
  /** For shared mailboxes the delegated address differs from the identity. */
  emailAddress?: string;
  request?: Request;
}

/** Distinct from a provider failure: the user did nothing wrong. */
export class PlanLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanLimitError";
  }
}

export interface ConnectMailboxResult {
  mailbox: Mailbox;
  isNew: boolean;
}

export async function connectMailbox(
  input: ConnectMailboxInput,
): Promise<ConnectMailboxResult> {
  const {
    orgId,
    userId,
    provider,
    identity,
    tokens,
    kind = "personal",
    request,
  } = input;

  if (!tokens.refreshToken) {
    // Without a refresh token we cannot sort anything an hour from now, so
    // treat it as a hard failure rather than connecting a mailbox that dies.
    throw new OAuthError(
      "no_refresh_token",
      "The provider did not issue a refresh token. Revoke access and reconnect.",
    );
  }

  const db = createAdminSupabase();
  const emailAddress = (input.emailAddress ?? identity.email).toLowerCase();
  const mailProvider = PROVIDER_TO_MAIL[provider];

  const { data: existing } = await db
    .from("mailboxes")
    .select("*")
    .eq("org_id", orgId)
    .eq("provider", mailProvider)
    .eq("provider_account_id", identity.subject)
    // Deliberately not also matching the address. The account id is the
    // stable identity; an address can be corrected or renamed, and matching
    // on both turns that into a duplicate mailbox rather than an update.
    .maybeSingle<Mailbox>();

  // Reconnecting a mailbox we already have is always allowed; it occupies a
  // slot it already held.
  if (!existing) {
    const verdict = await canConnectMailbox({ orgId, kind });
    if (!verdict.allowed) {
      throw new PlanLimitError(verdict.reason ?? "Your plan does not allow that");
    }
  }

  const payload = {
    org_id: orgId,
    user_id: kind === "shared" ? null : userId,
    provider: mailProvider,
    kind,
    email_address: emailAddress,
    display_name: identity.name,
    provider_account_id: identity.subject,
    provider_tenant_id: identity.tenantId,
    scopes: tokens.scopes,
    status: "active" as const,
    connected_at: new Date().toISOString(),
    last_error: null,
  };

  const { data: mailbox, error } = existing
    ? await db
        .from("mailboxes")
        .update(payload)
        .eq("id", existing.id)
        .select("*")
        .single<Mailbox>()
    : await db.from("mailboxes").insert(payload).select("*").single<Mailbox>();

  if (error || !mailbox) {
    throw new Error(`Could not save mailbox: ${error?.message ?? "unknown"}`);
  }

  await saveMailboxTokens({
    orgId,
    mailboxId: mailbox.id,
    provider: mailProvider,
    tokens: {
      refreshToken: tokens.refreshToken,
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes,
      tenantId: identity.tenantId,
    },
  });

  await recordAudit({
    orgId,
    actorUserId: userId,
    action: existing ? "mailbox.reconnected" : "mailbox.connected",
    targetType: "mailbox",
    targetId: mailbox.id,
    metadata: { provider: mailProvider, kind, scopes: tokens.scopes },
    request,
  });

  return { mailbox, isNew: !existing };
}

/** Revokes at the provider, purges Vault secrets, then drops the mailbox. */
export async function disconnectMailbox(params: {
  mailboxId: string;
  orgId: string;
  actorUserId: string;
  deleteData: boolean;
  request?: Request;
}): Promise<void> {
  const db = createAdminSupabase();

  const { data: current } = await db
    .from("mailboxes")
    .select("provider")
    .eq("id", params.mailboxId)
    .maybeSingle<{ provider: string }>();

  // Destroys OAuth tokens and IMAP app passwords alike.
  await db.rpc("purge_mailbox_secrets", { p_mailbox_id: params.mailboxId });

  // The credential is gone, but the poller may still hold a logged-in
  // connection for a few seconds. Close it now rather than let it idle out.
  if (current?.provider === "imap") {
    await forgetImapSession(params.mailboxId).catch((error) =>
      console.error("[disconnect] imap forget", error instanceof Error ? error.message : error),
    );
  }

  if (params.deleteData) {
    await db.from("mailboxes").delete().eq("id", params.mailboxId);
  } else {
    await db
      .from("mailboxes")
      .update({ status: "disconnected", sort_enabled: false })
      .eq("id", params.mailboxId);
  }

  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    action: params.deleteData ? "mailbox.deleted" : "mailbox.disconnected",
    targetType: "mailbox",
    targetId: params.mailboxId,
    request: params.request,
  });
}
