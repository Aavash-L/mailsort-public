import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createPkcePair, randomToken } from "@/lib/oauth/pkce";
import { writeOAuthState } from "@/lib/oauth/state-cookie";
import { buildAuthorizeUrl, type OAuthProviderId } from "@/lib/oauth/providers";
import { getSessionUser } from "@/lib/auth/session";
import { isProviderConfigured } from "@/lib/env";
import { DEFAULT_REDIRECT, isSafeRedirectPath } from "@/lib/safe-redirect";
import { googleSlots } from "@/lib/google/slots";
import { isVerified } from "@/lib/signup/gate";
import { createAdminSupabase } from "@/lib/supabase/admin";

const providerSchema = z.enum(["google", "microsoft"]);

const querySchema = z.object({
  intent: z.enum(["signin", "connect"]).default("signin"),
  redirectTo: z
    .string()
    .refine(isSafeRedirectPath, "unsafe redirect")
    .default(DEFAULT_REDIRECT),
  orgId: z.string().uuid().optional(),
  loginHint: z.string().email().optional(),
  shared: z.coerce.boolean().default(false),
  sharedAddress: z.string().email().optional(),
});

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ provider: string }> },
) {
  const { provider: rawProvider } = await ctx.params;
  const provider = providerSchema.safeParse(rawProvider);
  if (!provider.success) {
    return NextResponse.json({ error: "unknown_provider" }, { status: 404 });
  }

  if (!isProviderConfigured(provider.data)) {
    const url = new URL("/sign-in", request.nextUrl.origin);
    url.searchParams.set("error", "provider_not_configured");
    url.searchParams.set("provider", provider.data);
    return NextResponse.redirect(url);
  }

  /**
   * Connecting a mailbox needs a proven address. Signing in does not — that
   * is how an SSO user gets an account in the first place.
   */
  if (request.nextUrl.searchParams.get("intent") === "connect") {
    const user = await getSessionUser();
    if (user && !(await isVerified(user.id))) {
      const url = new URL("/verify", request.nextUrl.origin);
      url.searchParams.set("next", "/app");
      return NextResponse.redirect(url);
    }
  }

  /**
   * The cap is spent at Google's consent screen, not at our callback, so
   * somebody who cannot have a slot must be stopped before they are sent
   * there. Anyone already holding one carries on as normal — reconnecting is
   * not a new grant.
   */
  if (provider.data === "google") {
    const slots = await googleSlots();
    const hint = request.nextUrl.searchParams.get("loginHint");
    if (!slots.signupsOpen && !(await alreadyHasSlot(hint))) {
      const url = new URL("/waitlist", request.nextUrl.origin);
      url.searchParams.set("provider", "google");
      if (hint) url.searchParams.set("email", hint);
      return NextResponse.redirect(url);
    }
  }

  const query = querySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  if (!query.success) {
    return NextResponse.json(
      { error: "invalid_request", detail: query.error.issues },
      { status: 400 },
    );
  }

  const { intent, redirectTo, orgId, loginHint, shared, sharedAddress } =
    query.data;

  // A shared mailbox needs Mail.ReadWrite.Shared, which only makes sense
  // alongside the address being delegated to.
  const wantsShared = shared || !!sharedAddress;

  if (intent === "connect") {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.redirect(new URL("/sign-in", request.nextUrl.origin));
    }
  }

  const { verifier, challenge } = await createPkcePair();
  const state = randomToken(32);
  const nonce = randomToken(24);

  await writeOAuthState({
    state,
    verifier,
    nonce,
    provider: provider.data as OAuthProviderId,
    intent,
    redirectTo,
    orgId,
    sharedAddress,
    createdAt: Date.now(),
  });

  const authorizeUrl = buildAuthorizeUrl({
    provider: provider.data as OAuthProviderId,
    state,
    codeChallenge: challenge,
    nonce,
    loginHint,
    shared: wantsShared,
  });

  return NextResponse.redirect(authorizeUrl);
}

/**
 * Whether this address is already connected here. A reconnect spends no new
 * slot, so it must never be turned away at the wall — that would strand the
 * users we already have in order to protect room for users we cannot take.
 */
async function alreadyHasSlot(email: string | null): Promise<boolean> {
  if (!email) return false;
  const { data } = await createAdminSupabase()
    .from("mailboxes")
    .select("id")
    .eq("provider", "gmail")
    .eq("email_address", email)
    .limit(1)
    .maybeSingle<{ id: string }>();
  return !!data;
}
