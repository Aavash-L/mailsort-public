import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import type { MailProvider, OAuthTokenRow } from "@/lib/db/types";

export interface StoredTokens {
  refreshToken: string;
  accessToken?: string | null;
  accessTokenExpiresAt?: Date | null;
  scopes: string[];
  tenantId?: string | null;
}

/**
 * OAuth token material never sits in a normal column. It goes into Supabase
 * Vault (authenticated encryption, keys held outside the table) and we keep
 * only the resulting secret id. Reads and writes require the service role.
 */

function secretName(mailboxId: string, kind: "refresh" | "access") {
  return `mailbox:${mailboxId}:${kind}`;
}

export async function saveMailboxTokens(params: {
  orgId: string;
  mailboxId: string;
  provider: MailProvider;
  tokens: StoredTokens;
}): Promise<void> {
  const { orgId, mailboxId, provider, tokens } = params;
  const db = createAdminSupabase();

  const { data: existing } = await db
    .from("oauth_tokens")
    .select("*")
    .eq("mailbox_id", mailboxId)
    .maybeSingle<OAuthTokenRow>();

  const refreshSecretId = existing?.refresh_token_secret_id
    ? await updateSecret(existing.refresh_token_secret_id, tokens.refreshToken)
    : await createSecret(secretName(mailboxId, "refresh"), tokens.refreshToken);

  let accessSecretId: string | null = existing?.access_token_secret_id ?? null;
  if (tokens.accessToken) {
    accessSecretId = accessSecretId
      ? await updateSecret(accessSecretId, tokens.accessToken)
      : await createSecret(secretName(mailboxId, "access"), tokens.accessToken);
  }

  const row = {
    org_id: orgId,
    mailbox_id: mailboxId,
    provider,
    refresh_token_secret_id: refreshSecretId,
    access_token_secret_id: accessSecretId,
    access_token_expires_at: tokens.accessTokenExpiresAt?.toISOString() ?? null,
    scopes: tokens.scopes,
    tenant_id: tokens.tenantId ?? null,
    last_refreshed_at: new Date().toISOString(),
    refresh_failure_count: 0,
  };

  const { error } = await db
    .from("oauth_tokens")
    .upsert(row, { onConflict: "mailbox_id" });
  if (error) throw new Error(`Failed to persist oauth tokens: ${error.message}`);
}

export interface MailboxTokenState {
  refreshToken: string;
  accessToken: string | null;
  accessTokenExpiresAt: Date | null;
  scopes: string[];
  tenantId: string | null;
  refreshFailureCount: number;
}

export async function readMailboxTokens(
  mailboxId: string,
): Promise<MailboxTokenState | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("oauth_tokens")
    .select("*")
    .eq("mailbox_id", mailboxId)
    .maybeSingle<OAuthTokenRow>();
  if (!data) return null;

  const refreshToken = await readSecret(data.refresh_token_secret_id);
  if (!refreshToken) return null;

  const accessToken = data.access_token_secret_id
    ? await readSecret(data.access_token_secret_id)
    : null;

  return {
    refreshToken,
    accessToken,
    accessTokenExpiresAt: data.access_token_expires_at
      ? new Date(data.access_token_expires_at)
      : null,
    scopes: data.scopes ?? [],
    tenantId: data.tenant_id,
    refreshFailureCount: data.refresh_failure_count,
  };
}

/** Called after a refresh-grant round trip, to cache the new access token. */
export async function updateAccessToken(params: {
  mailboxId: string;
  accessToken: string;
  expiresAt: Date;
  refreshToken?: string;
}): Promise<void> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("oauth_tokens")
    .select("*")
    .eq("mailbox_id", params.mailboxId)
    .maybeSingle<OAuthTokenRow>();
  if (!data) throw new Error(`No token row for mailbox ${params.mailboxId}`);

  const accessSecretId = data.access_token_secret_id
    ? await updateSecret(data.access_token_secret_id, params.accessToken)
    : await createSecret(
        secretName(params.mailboxId, "access"),
        params.accessToken,
      );

  // Providers sometimes hand back a rotated refresh token; keep the newest.
  if (params.refreshToken) {
    await updateSecret(data.refresh_token_secret_id, params.refreshToken);
  }

  await db
    .from("oauth_tokens")
    .update({
      access_token_secret_id: accessSecretId,
      access_token_expires_at: params.expiresAt.toISOString(),
      last_refreshed_at: new Date().toISOString(),
      refresh_failure_count: 0,
    })
    .eq("mailbox_id", params.mailboxId);
}

export async function recordRefreshFailure(mailboxId: string): Promise<number> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("oauth_tokens")
    .select("refresh_failure_count")
    .eq("mailbox_id", mailboxId)
    .maybeSingle<{ refresh_failure_count: number }>();
  const next = (data?.refresh_failure_count ?? 0) + 1;
  await db
    .from("oauth_tokens")
    .update({ refresh_failure_count: next })
    .eq("mailbox_id", mailboxId);
  return next;
}

/** Purges Vault secrets, then the token row. Used by disconnect + delete. */
export async function purgeMailboxTokens(mailboxId: string): Promise<void> {
  const db = createAdminSupabase();
  const { error } = await db.rpc("purge_mailbox_secrets", {
    p_mailbox_id: mailboxId,
  });
  if (error) throw new Error(`Failed to purge tokens: ${error.message}`);
}

// --- thin Vault RPC wrappers -----------------------------------------------

async function createSecret(name: string, secret: string): Promise<string> {
  const db = createAdminSupabase();
  // Names are unique in Vault; a reconnect of the same mailbox would collide.
  const { data, error } = await db.rpc("vault_store_secret", {
    p_secret: secret,
    p_name: `${name}:${crypto.randomUUID().slice(0, 8)}`,
    p_description: "Mailsort OAuth token",
  });
  if (error || !data) {
    throw new Error(`Vault write failed: ${error?.message ?? "no id returned"}`);
  }
  return data as unknown as string;
}

async function updateSecret(id: string, secret: string): Promise<string> {
  const db = createAdminSupabase();
  const { error } = await db.rpc("vault_update_secret", {
    p_id: id,
    p_secret: secret,
  });
  if (error) throw new Error(`Vault update failed: ${error.message}`);
  return id;
}

async function readSecret(id: string): Promise<string | null> {
  const db = createAdminSupabase();
  const { data, error } = await db.rpc("vault_read_secret", { p_id: id });
  if (error) throw new Error(`Vault read failed: ${error.message}`);
  return (data as unknown as string | null) ?? null;
}
