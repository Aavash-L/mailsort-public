import Link from "next/link";
import { ArrowLeft, LifeBuoy } from "lucide-react";
import { ProviderButtons } from "@/components/auth/provider-buttons";
import { SigninForm } from "@/components/auth/signin-form";
import {
  AuthShell,
  LegalNote,
  NextSteps,
  OrDivider,
  SIGNUP_STEPS,
} from "@/components/auth/auth-shell";
import { BRAND } from "@/lib/brand";
import { getSessionUser } from "@/lib/auth/session";
import { DEFAULT_REDIRECT, isSafeRedirectPath } from "@/lib/safe-redirect";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export const metadata = {
  title: "Sign in",
  description: `Sign in to ${BRAND.name} with Microsoft, Google or your password.`,
};

const ERROR_COPY: Record<string, string> = {
  access_denied: "You cancelled the sign-in. Nothing was connected.",
  missing_mailbox_scope:
    "Mailbox permission wasn't granted. Try again and leave the mail permission checked — Mailsort can't file anything without it.",
  no_refresh_token:
    "Your provider didn't issue a long-lived token. Remove this app from your account's connected apps, then try again.",
  state_mismatch: "That sign-in link expired. Give it another go.",
  // The detail carries the specific limit, so let it through unchanged.
  plan_limit: "",
  provider_not_configured:
    "That provider isn't set up on this deployment yet.",
  connection_failed:
    "The mailbox couldn't be connected. Nothing was changed in it. Try again, or use a different provider.",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    detail?: string;
    next?: string;
    reset?: string;
  }>;
}) {
  const { error, detail, next, reset } = await searchParams;
  const destination = isSafeRedirectPath(next) ? next : DEFAULT_REDIRECT;

  // A failed mailbox connection lands here even for someone already signed
  // in. Offering them a sign-in form reads as having been logged out, so they
  // get a way back and a way to retry instead.
  const user = error ? await getSessionUser() : null;
  const message =
    error ? ERROR_COPY[error] || detail || "Something went wrong. Try again." : null;

  if (user && message) {
    return (
      <AuthShell
        title="That mailbox didn't connect"
        description="Your account is fine, and nothing in your mailbox was changed."
        footer={
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <LifeBuoy className="size-4 shrink-0" />
            <span>
              Still stuck? Write to{" "}
              <a href={`mailto:${BRAND.supportEmail}`} className="text-foreground underline underline-offset-4">
                {BRAND.supportEmail}
              </a>
            </span>
          </p>
        }
      >
        <Alert variant="destructive" className="mb-6">
          <AlertTitle>Couldn&apos;t connect</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>

        <p className="mb-3 text-sm font-medium">Try again</p>
        <ProviderButtons intent="connect" redirectTo="/app" />

        <Button
          variant="ghost"
          className="mt-6"
          nativeButton={false}
          render={<Link href="/app" />}
        >
          <ArrowLeft data-icon="inline-start" />
          Back to your mailboxes
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Welcome back"
      description={`Sign in to ${BRAND.name}.`}
      aside={<NextSteps title="New here? This is how setup works" steps={SIGNUP_STEPS} />}
      footer={
        <>
          <p className="text-muted-foreground text-sm">
            No account yet?{" "}
            <Link href="/sign-up" className="text-foreground font-medium underline underline-offset-4">
              Start sorting free
            </Link>
          </p>
          <p className="text-muted-foreground text-xs leading-relaxed text-pretty">
            {BRAND.name} only labels and moves mail. It never sends, replies to
            or deletes anything, and never stores message contents.
          </p>
          <LegalNote />
        </>
      }
    >
      {reset ? (
        <Alert role="status" className="mb-6">
          <AlertTitle>Password changed</AlertTitle>
          <AlertDescription>
            Sign in with your new password. For your safety, every other device
            has been signed out.
          </AlertDescription>
        </Alert>
      ) : null}

      {message ? (
        <Alert variant="destructive" className="mb-6">
          <AlertTitle>Couldn&apos;t connect</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}

      <ProviderButtons redirectTo={destination} />

      <OrDivider label="or with a password" />

      <SigninForm next={destination} />
    </AuthShell>
  );
}
