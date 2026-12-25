import Link from "next/link";
import { Check } from "lucide-react";
import { Logo } from "@/components/logo";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/**
 * The frame every account page shares: the form on the left, and on wide
 * screens a quiet panel saying what happens next. On a phone the panel
 * follows the form, so the first thing on screen is always the thing to do.
 */
export function AuthShell({
  title,
  description,
  children,
  aside,
  footer,
}: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  aside?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
      <main className="flex flex-1 flex-col px-5 py-8 sm:px-8">
        <Link
          href="/"
          className="flex w-fit items-center gap-2 text-[0.9375rem] font-semibold tracking-tight"
          aria-label={`${BRAND.name} home`}
        >
          <Logo className="size-6" />
          {BRAND.name}
        </Link>

        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">
          <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.025em] text-balance">
            {title}
          </h1>
          {description ? (
            <div className="text-muted-foreground mt-2 text-[0.9375rem] leading-relaxed text-pretty">
              {description}
            </div>
          ) : null}
          <div className="mt-8">{children}</div>
          {footer ? <div className="mt-8 space-y-3">{footer}</div> : null}
        </div>
      </main>

      {aside ? (
        <aside className="bg-card border-border border-t px-5 py-10 sm:px-8 lg:flex lg:items-center lg:border-t-0 lg:border-l lg:px-14">
          <div className="mx-auto w-full max-w-md">{aside}</div>
        </aside>
      ) : null}
    </div>
  );
}

/** A short numbered list of what comes next, with the current step marked. */
export function NextSteps({
  title,
  steps,
  current = 0,
}: {
  title: string;
  steps: Array<{ title: string; body: string }>;
  current?: number;
}) {
  return (
    <div>
      <p className="text-primary text-sm font-medium">{title}</p>
      <ol className="mt-6 space-y-6">
        {steps.map((step, i) => (
          <li key={step.title} className="flex gap-4">
            <span
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-full border text-xs font-semibold tabular-nums",
                i === current
                  ? "border-primary bg-primary text-primary-foreground"
                  : i < current
                    ? "border-primary/40 text-primary"
                    : "border-border text-muted-foreground",
              )}
            >
              {i < current ? <Check className="size-3.5" /> : i + 1}
            </span>
            <div>
              <p className="font-medium">{step.title}</p>
              <p className="text-muted-foreground mt-0.5 text-sm leading-relaxed text-pretty">
                {step.body}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export const SIGNUP_STEPS = [
  {
    title: "Create your account",
    body: "With Microsoft or Google, or an email and password.",
  },
  {
    title: "Connect a mailbox",
    body: "Outlook and Microsoft 365 are available now. Gmail is in limited beta.",
  },
  {
    title: "Review your folder plan",
    body: "Mailsort reads senders and subjects from recent mail and suggests folders. Nothing moves yet.",
  },
  {
    title: "Approve, and it starts sorting",
    body: "Recent mail is caught up and new mail is filed as it arrives. Undo anything.",
  },
];

/** The divider between provider buttons and the password form. */
export function OrDivider({ label }: { label: string }) {
  return (
    <div className="my-6 flex items-center gap-3">
      <span className="bg-border h-px flex-1" />
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="bg-border h-px flex-1" />
    </div>
  );
}

export function LegalNote() {
  return (
    <p className="text-muted-foreground text-xs leading-relaxed text-pretty">
      By continuing you agree to the{" "}
      <Link href="/terms" className="text-foreground underline underline-offset-4">
        Terms
      </Link>{" "}
      and{" "}
      <Link href="/privacy" className="text-foreground underline underline-offset-4">
        Privacy Policy
      </Link>
      .
    </p>
  );
}
