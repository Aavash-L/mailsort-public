import "server-only";

import {
  readMailboxTokens,
  updateAccessToken,
  recordRefreshFailure,
} from "@/lib/crypto/token-vault";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { notifyNeedsReauth } from "@/lib/mailboxes/notify";
import {
  refreshAccessToken,
  OAuthError,
  type OAuthProviderId,
} from "@/lib/oauth/providers";
import { ProviderError } from "./errors";
import type { MailProvider } from "@/lib/db/types";

/** Refresh a little early; a token that expires mid-flight is a failed job. */
const EXPIRY_SKEW_MS = 120_000;

/** After this many consecutive failures we stop guessing and ask the user. */
const REAUTH_THRESHOLD = 3;

const MAIL_TO_OAUTH: Record<string, OAuthProviderId> = {
  gmail: "google",
  outlook: "microsoft",
};

/**
 * One in-flight refresh per mailbox. Without this, a backfill running twenty
 * concurrent batches would fire twenty refresh grants at once — and providers
 * that rotate refresh tokens would invalidate nineteen of them.
 */
const inFlight = new Map<string, Promise<string>>();

/**
 * The token we already fetched, reused until it is nearly expired.
 *
 * Without this every provider call re-read the vault: two round trips for a
 * token we were holding a moment ago. Applying a five-folder plan therefore
 * spent ten Supabase requests on credentials alone, on top of the Graph calls
 * and the writes — and Cloudflare caps how many subrequests one request may
 * make. Confirming a plan hit that ceiling and died half way through, having
 * created two folders of four.
 *
 * Safe to hold: these are short-lived access tokens, the cache lives only as
 * long as the isolate, and it is dropped the moment a refresh replaces it.
 */
const cached = new Map<string, { token: string; expiresAt: number }>();

/** Called when a token is replaced or a mailbox disconnected. */
export function forgetCachedToken(mailboxId: string): void {
  cached.delete(mailboxId);
}

export interface AccessTokenContext {
  mailboxId: string;
  provider: MailProvider;
}

export async function getAccessToken(
  ctx: AccessTokenContext,
): Promise<string> {
  const held = cached.get(ctx.mailboxId);
  if (held && held.expiresAt - EXPIRY_SKEW_MS > Date.now()) return held.token;

  const existing = inFlight.get(ctx.mailboxId);
  if (existing) return existing;

  const task = resolveAccessToken(ctx).finally(() => {
    inFlight.delete(ctx.mailboxId);
  });
  inFlight.set(ctx.mailboxId, task);
  return task;
}

async function resolveAccessToken(ctx: AccessTokenContext): Promise<string> {
  const stored = await readMailboxTokens(ctx.mailboxId);
  if (!stored) {
    // Deliberately not "reconnect it": this is also what a vault read that
    // came back empty looks like, and telling someone to reconnect a mailbox
    // whose credentials are fine sends them round a loop that cannot help.
    throw new ProviderError(
      "auth_expired",
      "Could not read this mailbox's credentials. If this keeps happening, reconnect it.",
    );
  }

  const stillValid =
    stored.accessToken &&
    stored.accessTokenExpiresAt &&
    stored.accessTokenExpiresAt.getTime() - EXPIRY_SKEW_MS > Date.now();

  if (stillValid) {
    cached.set(ctx.mailboxId, {
      token: stored.accessToken!,
      expiresAt: stored.accessTokenExpiresAt!.getTime(),
    });
    return stored.accessToken!;
  }

  const oauthProvider = MAIL_TO_OAUTH[ctx.provider];
  if (!oauthProvider) {
    throw new ProviderError(
      "invalid_request",
      `No refresh flow for provider ${ctx.provider}`,
    );
  }

  try {
    const refreshed = await refreshAccessToken({
      provider: oauthProvider,
      refreshToken: stored.refreshToken,
      scopes: stored.scopes,
    });

    await updateAccessToken({
      mailboxId: ctx.mailboxId,
      accessToken: refreshed.accessToken,
      expiresAt: refreshed.expiresAt,
      // Microsoft rotates refresh tokens; keep whichever is newest.
      refreshToken: refreshed.refreshToken ?? undefined,
    });

    cached.set(ctx.mailboxId, {
      token: refreshed.accessToken,
      expiresAt: refreshed.expiresAt.getTime(),
    });
    await clearMailboxError(ctx.mailboxId);
    return refreshed.accessToken;
  } catch (error) {
    return handleRefreshFailure(ctx, error);
  }
}

async function handleRefreshFailure(
  ctx: AccessTokenContext,
  error: unknown,
): Promise<never> {
  const oauthError = error instanceof OAuthError ? error : null;

  // invalid_grant means the user revoked access, changed their password, or
  // Google expired the token because the app is still in Testing. No amount of
  // retrying fixes any of those.
  const revoked =
    oauthError?.code === "invalid_grant" ||
    oauthError?.code === "unauthorized_client";

  const failures = await recordRefreshFailure(ctx.mailboxId);

  if (revoked || failures >= REAUTH_THRESHOLD) {
    await markNeedsReauth(
      ctx.mailboxId,
      oauthError?.message ?? "Could not refresh mailbox access",
    );
    throw new ProviderError(
      "auth_expired",
      "Mailbox access expired. Reconnect this mailbox to resume sorting.",
      { cause: error, providerCode: oauthError?.code },
    );
  }

  throw new ProviderError("server_error", "Token refresh failed, will retry", {
    cause: error,
    providerCode: oauthError?.code,
  });
}

async function markNeedsReauth(mailboxId: string, reason: string) {
  // A mailbox that needs reconnecting must not keep serving a cached token.
  forgetCachedToken(mailboxId);
  const db = createAdminSupabase();
  const { data: was } = await db
    .from("mailboxes")
    .select("status")
    .eq("id", mailboxId)
    .maybeSingle<{ status: string }>();

  await db
    .from("mailboxes")
    .update({
      status: "needs_reauth",
      sort_enabled: false,
      last_error: reason,
    })
    .eq("id", mailboxId);

  // Only on the way in. A dead token fails on every sweep, and this must not
  // turn into an hourly email. Never let a failed send break the caller.
  if (was?.status !== "needs_reauth") {
    await notifyNeedsReauth(mailboxId).catch((error) =>
      console.error("[reauth notice]", error),
    );
  }
}

async function clearMailboxError(mailboxId: string) {
  const db = createAdminSupabase();
  await db
    .from("mailboxes")
    .update({ last_error: null })
    .eq("id", mailboxId)
    .eq("status", "needs_reauth");
}

/** Test seam. */
export function resetAccessTokenCache(): void {
  cached.clear();
  inFlight.clear();
}
