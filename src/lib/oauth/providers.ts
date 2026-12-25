import "server-only";

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { providerCredentials, serverEnv } from "@/lib/env";
import type { MailProvider } from "@/lib/db/types";

export type OAuthProviderId = "google" | "microsoft";

export const PROVIDER_TO_MAIL: Record<OAuthProviderId, MailProvider> = {
  google: "gmail",
  microsoft: "outlook",
};

/**
 * The only mailbox scopes we ask for. gmail.modify can label and move but
 * cannot permanently delete; Mail.ReadWrite is the Graph equivalent. Neither
 * grants send permission, which keeps the product honest about its one job.
 */
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.modify",
];

export const MICROSOFT_SCOPES = [
  "openid",
  "email",
  "profile",
  "offline_access",
  /**
   * Needed to ask Graph what the mailbox is actually called.
   *
   * The `email` claim on a Microsoft identity token is the account's primary
   * address, which on a personal account is routinely a Gmail one — so an
   * Outlook mailbox was showing up labelled with a gmail.com address. Without
   * User.Read, /me returns 403 and there is no way to find the real name.
   */
  "https://graph.microsoft.com/User.Read",
  "https://graph.microsoft.com/Mail.ReadWrite",
];

/** Added only for org shared mailboxes (info@, billing@). */
export const MICROSOFT_SHARED_SCOPE =
  "https://graph.microsoft.com/Mail.ReadWrite.Shared";

export interface TokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  scopes: string[];
  idToken: string | null;
}

export interface VerifiedIdentity {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  avatarUrl: string | null;
  tenantId: string | null;
}

// --- endpoints --------------------------------------------------------------

function microsoftTenant(): string {
  return providerCredentials("microsoft").tenant;
}

export function authorizeEndpoint(provider: OAuthProviderId): string {
  return provider === "google"
    ? "https://accounts.google.com/o/oauth2/v2/auth"
    : `https://login.microsoftonline.com/${microsoftTenant()}/oauth2/v2.0/authorize`;
}

export function tokenEndpoint(provider: OAuthProviderId): string {
  return provider === "google"
    ? "https://oauth2.googleapis.com/token"
    : `https://login.microsoftonline.com/${microsoftTenant()}/oauth2/v2.0/token`;
}

export function redirectUri(provider: OAuthProviderId): string {
  const base = serverEnv().NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  return `${base}/api/auth/${provider}/callback`;
}

function clientCredentials(provider: OAuthProviderId) {
  const creds = providerCredentials(provider);
  return { id: creds.clientId, secret: creds.clientSecret };
}

export function scopesFor(
  provider: OAuthProviderId,
  opts: { shared?: boolean } = {},
): string[] {
  if (provider === "google") return GOOGLE_SCOPES;
  return opts.shared
    ? [...MICROSOFT_SCOPES, MICROSOFT_SHARED_SCOPE]
    : MICROSOFT_SCOPES;
}

// --- authorization URL ------------------------------------------------------

export function buildAuthorizeUrl(params: {
  provider: OAuthProviderId;
  state: string;
  codeChallenge: string;
  nonce: string;
  loginHint?: string;
  shared?: boolean;
  /** Forces the consent screen so Google reissues a refresh token. */
  forceConsent?: boolean;
}): string {
  const { provider } = params;
  const url = new URL(authorizeEndpoint(provider));
  const search = url.searchParams;

  search.set("client_id", clientCredentials(provider).id);
  search.set("redirect_uri", redirectUri(provider));
  search.set("response_type", "code");
  search.set("scope", scopesFor(provider, { shared: params.shared }).join(" "));
  search.set("state", params.state);
  search.set("nonce", params.nonce);
  search.set("code_challenge", params.codeChallenge);
  search.set("code_challenge_method", "S256");
  if (params.loginHint) search.set("login_hint", params.loginHint);

  if (provider === "google") {
    // Google only returns a refresh token with access_type=offline, and only
    // on the first consent unless we force the prompt.
    search.set("access_type", "offline");
    search.set("include_granted_scopes", "true");
    if (params.forceConsent !== false) search.set("prompt", "consent");
  } else {
    search.set("response_mode", "query");
    if (params.forceConsent) search.set("prompt", "consent");
  }

  return url.toString();
}

/** Admin consent URL for a Microsoft tenant, used by the Team plan. */
export function microsoftAdminConsentUrl(params: {
  tenant?: string;
  state: string;
}): string {
  const base = serverEnv().NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  const url = new URL(
    `https://login.microsoftonline.com/${params.tenant ?? "common"}/adminconsent`,
  );
  url.searchParams.set("client_id", providerCredentials("microsoft").clientId);
  url.searchParams.set("redirect_uri", `${base}/api/auth/microsoft/admin-consent`);
  url.searchParams.set("state", params.state);
  return url.toString();
}

// --- token exchange ---------------------------------------------------------

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

async function postToken(
  provider: OAuthProviderId,
  body: Record<string, string>,
): Promise<TokenResponse> {
  const creds = clientCredentials(provider);
  const res = await fetch(tokenEndpoint(provider), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...body,
      client_id: creds.id,
      client_secret: creds.secret,
    }),
  });

  const json = (await res.json()) as RawTokenResponse;
  if (!res.ok || !json.access_token) {
    throw new OAuthError(
      json.error ?? `token_request_failed_${res.status}`,
      json.error_description ?? "Token endpoint rejected the request",
    );
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? null,
    expiresAt: new Date(Date.now() + (json.expires_in ?? 3600) * 1000),
    scopes: json.scope ? json.scope.split(" ").filter(Boolean) : [],
    idToken: json.id_token ?? null,
  };
}

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

export async function exchangeCode(params: {
  provider: OAuthProviderId;
  code: string;
  codeVerifier: string;
}): Promise<TokenResponse> {
  return postToken(params.provider, {
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: redirectUri(params.provider),
    code_verifier: params.codeVerifier,
  });
}

export async function refreshAccessToken(params: {
  provider: OAuthProviderId;
  refreshToken: string;
  scopes?: string[];
}): Promise<TokenResponse> {
  const body: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
  };
  // Microsoft wants the scope list echoed back on refresh; Google does not.
  if (params.provider === "microsoft") {
    body.scope = (params.scopes ?? MICROSOFT_SCOPES).join(" ");
  }
  return postToken(params.provider, body);
}

// --- id_token verification --------------------------------------------------

const jwks = {
  google: createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs")),
  microsoft: createRemoteJWKSet(
    new URL("https://login.microsoftonline.com/common/discovery/v2.0/keys"),
  ),
} as const;

export async function verifyIdToken(params: {
  provider: OAuthProviderId;
  idToken: string;
  nonce: string;
}): Promise<VerifiedIdentity> {
  const { provider, idToken, nonce } = params;
  const audience = clientCredentials(provider).id;

  const { payload } = await jwtVerify(idToken, jwks[provider], {
    audience,
    // Multi-tenant Microsoft issues per-tenant issuers, so we validate the
    // shape below rather than pinning a single string here.
    issuer:
      provider === "google"
        ? ["https://accounts.google.com", "accounts.google.com"]
        : undefined,
  });

  if (payload.nonce !== nonce) {
    throw new OAuthError("nonce_mismatch", "id_token nonce did not match");
  }

  if (provider === "microsoft") {
    assertMicrosoftIssuer(payload);
  }

  return provider === "google"
    ? googleIdentity(payload)
    : microsoftIdentity(payload);
}

function assertMicrosoftIssuer(payload: JWTPayload) {
  const tid = typeof payload.tid === "string" ? payload.tid : null;
  const expected = `https://login.microsoftonline.com/${tid}/v2.0`;
  if (!tid || payload.iss !== expected) {
    throw new OAuthError(
      "issuer_mismatch",
      "id_token issuer did not match its tenant claim",
    );
  }
}

function googleIdentity(payload: JWTPayload): VerifiedIdentity {
  const email = typeof payload.email === "string" ? payload.email : null;
  if (!email) throw new OAuthError("no_email", "Google did not return an email");
  if (payload.email_verified === false) {
    throw new OAuthError("email_unverified", "Google email is not verified");
  }
  return {
    subject: String(payload.sub),
    email: email.toLowerCase(),
    emailVerified: true,
    name: typeof payload.name === "string" ? payload.name : null,
    avatarUrl: typeof payload.picture === "string" ? payload.picture : null,
    tenantId: null,
  };
}

function microsoftIdentity(payload: JWTPayload): VerifiedIdentity {
  const email =
    (typeof payload.email === "string" && payload.email) ||
    (typeof payload.preferred_username === "string" &&
    payload.preferred_username.includes("@")
      ? payload.preferred_username
      : null);
  if (!email) {
    throw new OAuthError("no_email", "Microsoft did not return a mail address");
  }
  return {
    // `oid` is stable per user per tenant; `sub` is pairwise per application.
    subject: typeof payload.oid === "string" ? payload.oid : String(payload.sub),
    email: email.toLowerCase(),
    emailVerified: true,
    name: typeof payload.name === "string" ? payload.name : null,
    avatarUrl: null,
    tenantId: typeof payload.tid === "string" ? payload.tid : null,
  };
}

/**
 * The address of the mailbox we are about to sort.
 *
 * Not the same thing as the address on the identity token. A Microsoft
 * Account can be created against any address — a Gmail one, commonly — and
 * that is what lands in the `email` claim, while the mailbox being sorted is
 * something@outlook.com entirely. Storing the claim meant showing people a
 * Gmail address on their Outlook mailbox, and keying uniqueness on an address
 * that has nothing to do with the mail.
 *
 * Graph knows the real one, so ask it. Google's claim is the mailbox, so
 * there is nothing to ask.
 */
export async function resolveMailboxAddress(params: {
  provider: OAuthProviderId;
  accessToken: string;
  fallback: string;
}): Promise<string> {
  if (params.provider !== "microsoft") return params.fallback.toLowerCase();

  try {
    const response = await fetch(
      "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName",
      { headers: { Authorization: `Bearer ${params.accessToken}` } },
    );
    if (!response.ok) {
      // Worth saying out loud. A quiet fallback here made a 403 look like
      // Graph agreeing with the token, which cost an hour of looking in the
      // wrong place.
      console.warn(
        `[oauth] Graph /me returned ${response.status}; falling back to the token address`,
      );
      return params.fallback.toLowerCase();
    }

    const data = (await response.json()) as {
      mail?: string | null;
      userPrincipalName?: string | null;
    };
    const address = data.mail ?? data.userPrincipalName;
    // A UPN is not always a real address on personal accounts; only take it
    // when it looks like one.
    if (address && address.includes("@")) return address.toLowerCase();
    return params.fallback.toLowerCase();
  } catch {
    // Never fail a connection over a cosmetic lookup.
    return params.fallback.toLowerCase();
  }
}

/**
 * Google lets a user uncheck individual scopes on the consent screen. Without
 * gmail.modify the product cannot do its one job, so we stop there rather than
 * connecting a mailbox that will fail on every sort.
 */
export function assertMailboxScopeGranted(
  provider: OAuthProviderId,
  granted: string[],
): void {
  const required =
    provider === "google"
      ? "https://www.googleapis.com/auth/gmail.modify"
      : "https://graph.microsoft.com/mail.readwrite";

  const normalized = granted.map((s) => s.toLowerCase());
  // Microsoft returns bare scope names ("Mail.ReadWrite") as often as fully
  // qualified ones, so accept either shape.
  const shortName = required.slice(required.lastIndexOf("/") + 1);
  const ok = normalized.some((s) => s === required || s === shortName);

  if (!ok) {
    throw new OAuthError(
      "missing_mailbox_scope",
      "Mailbox permission was not granted. Reconnect and leave the mail permission checked.",
    );
  }
}
