import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { consumeOAuthState } from "@/lib/oauth/state-cookie";
import {
  exchangeCode,
  verifyIdToken,
  assertMailboxScopeGranted,
  resolveMailboxAddress,
  OAuthError,
  type OAuthProviderId,
} from "@/lib/oauth/providers";
import {
  establishSessionForIdentity,
  getSessionUser,
  getOrgContext,
} from "@/lib/auth/session";
import { PlanLimitError, connectMailbox } from "@/lib/mailboxes/connect";
import { safeRedirect } from "@/lib/safe-redirect";
import { isProviderConfigured } from "@/lib/env";
import { claimGoogleSlot } from "@/lib/google/slots";
import { markVerifiedBySso } from "@/lib/signup/gate";

const providerSchema = z.enum(["google", "microsoft"]);

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ provider: string }> },
) {
  const origin = request.nextUrl.origin;
  const { provider: rawProvider } = await ctx.params;
  const parsedProvider = providerSchema.safeParse(rawProvider);
  if (!parsedProvider.success) {
    return NextResponse.json({ error: "unknown_provider" }, { status: 404 });
  }
  const provider = parsedProvider.data as OAuthProviderId;

  if (!isProviderConfigured(provider)) {
    return fail(origin, "provider_not_configured", `${provider} is not configured`);
  }

  const params = request.nextUrl.searchParams;

  // The provider reports user-side cancellation here, not as an exception.
  const providerError = params.get("error");
  if (providerError) {
    return fail(origin, providerError, params.get("error_description"));
  }

  const code = params.get("code");
  const stateParam = params.get("state");
  if (!code || !stateParam) {
    return fail(origin, "missing_code", "Authorization response was incomplete");
  }

  const state = await consumeOAuthState(stateParam);
  if (!state || state.provider !== provider) {
    return fail(origin, "state_mismatch", "Sign-in request expired. Try again.");
  }

  try {
    const tokens = await exchangeCode({
      provider,
      code,
      codeVerifier: state.verifier,
    });

    if (!tokens.idToken) {
      throw new OAuthError("no_id_token", "Provider did not return an id_token");
    }

    const identity = await verifyIdToken({
      provider,
      idToken: tokens.idToken,
      nonce: state.nonce,
    });

    assertMailboxScopeGranted(provider, tokens.scopes);

    // Consent has already happened, so the slot is already spent whatever we
    // do next. Record it before anything that can fail, or a hiccup during
    // setup would leave the cap undercounted for good.
    if (provider === "google") await claimGoogleSlot(identity.subject);

    // Sign in first: connecting a mailbox needs a user and an org to hang off.
    let user = await getSessionUser();
    if (state.intent === "signin" || !user) {
      await establishSessionForIdentity(identity);
      user = await getSessionUser();
    }
    if (!user) throw new Error("Session could not be established");

    // Google and Microsoft have already proved this address owns itself.
    await markVerifiedBySso(user.id);

    const orgContext = await getOrgContext(state.orgId);
    if (!orgContext) throw new Error("No workspace found for this account");

    // Ask the provider what this mailbox is actually called, rather than
    // trusting the address on the identity token.
    const mailboxAddress = state.sharedAddress
      ? state.sharedAddress
      : await resolveMailboxAddress({
          provider,
          accessToken: tokens.accessToken,
          fallback: identity.email,
        });

    const { mailbox, isNew } = await connectMailbox({
      orgId: orgContext.org.id,
      userId: user.id,
      provider,
      identity,
      tokens,
      kind: state.sharedAddress ? "shared" : "personal",
      emailAddress: mailboxAddress,
      request,
    });

    // A brand new mailbox goes straight into onboarding; a reconnect returns
    // wherever the user started from.
    const destination =
      isNew && mailbox.onboarding_state === "pending"
        ? `/app/onboarding/${mailbox.id}`
        : safeRedirect(state.redirectTo, origin);

    return NextResponse.redirect(new URL(destination, origin));
  } catch (error) {
    if (error instanceof PlanLimitError) {
      return fail(origin, "plan_limit", error.message);
    }
    if (error instanceof OAuthError) {
      return fail(origin, error.code, error.message);
    }
    console.error("[oauth callback]", error);
    return fail(
      origin,
      "connection_failed",
      error instanceof Error ? error.message : "Something went wrong",
    );
  }
}

function fail(origin: string, code: string, detail?: string | null) {
  const url = new URL("/sign-in", origin);
  url.searchParams.set("error", code);
  if (detail) url.searchParams.set("detail", detail);
  return NextResponse.redirect(url);
}
