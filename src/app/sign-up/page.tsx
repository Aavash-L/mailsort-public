import Link from "next/link";
import Script from "next/script";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { SignupForm } from "@/components/auth/signup-form";
import { ProviderButtons } from "@/components/auth/provider-buttons";
import {
  AuthShell,
  LegalNote,
  NextSteps,
  OrDivider,
  SIGNUP_STEPS,
} from "@/components/auth/auth-shell";
import { PLANS } from "@/lib/billing/plans";
import { isSafeRedirectPath } from "@/lib/safe-redirect";

export const metadata = {
  title: "Create an account",
  description:
    "Start with 100 emails sorted free, no card. Connect Outlook or Gmail and approve your folders before anything moves.",
};

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  if (await getSessionUser()) redirect("/app");
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? null;

  /**
   * Somebody who picked a plan on the pricing page should land back on it,
   * not at the top of a page they have already read. Validated rather than
   * trusted: this value reaches a redirect, and an open one here would be a
   * sign-in page handing visitors to somebody else's.
   *
   * It only carries the choice. Nothing is charged by arriving on Billing —
   * the card is entered in Stripe's own checkout, a step further on.
   */
  const { next } = await searchParams;
  const destination = isSafeRedirectPath(next) ? next : "/app";

  return (
    <AuthShell
      title="Start sorting free"
      description={
        <>
          {PLANS.free.limits.emailsLifetime} emails sorted free, one time. No
          card required.
        </>
      }
      aside={<NextSteps title="What happens next" steps={SIGNUP_STEPS} />}
      footer={
        <>
          <p className="text-muted-foreground text-sm">
            Already have an account?{" "}
            <Link
              href={`/sign-in?next=${encodeURIComponent(destination)}`}
              className="text-foreground font-medium underline underline-offset-4"
            >
              Sign in
            </Link>
          </p>
          <LegalNote />
        </>
      }
    >
      {siteKey ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js"
          strategy="afterInteractive"
        />
      ) : null}

      <p className="text-muted-foreground mb-4 text-sm text-pretty">
        Continuing with Microsoft or Google creates your account and connects
        that mailbox in one step. You&apos;ll see a folder plan next &mdash;
        nothing moves until you approve it.
      </p>

      <ProviderButtons intent="signin" redirectTo={destination} />

      <OrDivider label="or with an email and password" />

      <SignupForm siteKey={siteKey} next={destination} />
    </AuthShell>
  );
}
