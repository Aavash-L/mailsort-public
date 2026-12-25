"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSignedIn } from "@/components/session-aware-nav";
import {
  PLANS,
  SELF_SERVE_PLANS,
  annualSavingPercent,
  displayMonthlyCents,
  formatCents,
  priceCents,
} from "@/lib/billing/plans";
import type { BillingInterval, PlanDefinition } from "@/lib/billing/plans";
import type { BillingPlan } from "@/lib/db/types";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";
import { SectionHeading } from "./section-heading";

/**
 * Who each plan is for, in one line. The limits themselves come from the
 * plan definitions, so this is the only copy here that is not derived.
 */
/**
 * What each plan is for, led by the benefit rather than the number. The
 * number is one line below, stated exactly, because a limit somebody only
 * discovers after paying is the kind that loses a customer for good.
 */
const AUDIENCE: Record<BillingPlan, string> = {
  free: "Try it free on 100 emails.",
  pro: "Keep your everyday email organized.",
  creator: "More room for busy inboxes.",
  team: "Sorting for your whole team.",
  enterprise: "For companies with a security review.",
};

/**
 * The allowance and the mailbox count, once, in the words the app counts in.
 * Stated on the card and deliberately not repeated in the feature list
 * below it — the same number twice reads as two different limits.
 */
function allowanceLine(plan: PlanDefinition): string {
  const limits = plan.limits;
  if (limits.emailsLifetime !== null) {
    return `${limits.emailsLifetime} emails sorted, one time`;
  }
  if (limits.emailsPerPeriod === null) return "Allowance agreed with you";

  const count = limits.emailsPerPeriod.toLocaleString();
  const emails = plan.perSeat
    ? `${count} emails per seat/month, pooled across the team`
    : `${count} emails/month`;

  // Team's ceiling is 10,000, which is a real enforced number rather than
  // "unlimited"; on a per-seat plan it is never the binding constraint, so
  // it is left off rather than dressed up.
  if (plan.perSeat) return emails;
  return `${emails} · ${limits.mailboxes} mailboxes`;
}

/**
 * The paid plans only. Free is not a fourth column: it is a trial, and giving
 * it equal billing invited people to compare a one-time 100 against three
 * monthly allowances as though they were the same kind of thing. It leads the
 * section instead, where it reads as the way in.
 */
const CARDS: BillingPlan[] = [...SELF_SERVE_PLANS];
const FEATURED: BillingPlan = "pro";

export function Pricing() {
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const saving = annualSavingPercent(PLANS.pro);
  const signedIn = useSignedIn();

  return (
    <section id="pricing" aria-labelledby="pricing-title" className="scroll-mt-20 py-16 sm:py-24">
      <div className="mx-auto w-full max-w-page px-5 sm:px-8">
        <div className="flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
          <SectionHeading
            id="pricing-title"
            eyebrow="Pricing"
            title="Less email filing. More time for your work."
          >
            Automatically organize incoming email into folders you choose.{" "}
            <Link href="#demo" className="text-foreground underline underline-offset-4">
              See an example
            </Link>
            .
          </SectionHeading>

          <div
            role="radiogroup"
            aria-label="Billing period"
            className="bg-muted inline-flex w-fit shrink-0 rounded-xl p-1"
          >
            {(["monthly", "annual"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={interval === option}
                onClick={() => setInterval(option)}
                onKeyDown={(e) => {
                  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
                    e.preventDefault();
                    const next = option === "monthly" ? "annual" : "monthly";
                    setInterval(next);
                    (e.currentTarget.parentElement?.querySelector(
                      `[data-option="${next}"]`,
                    ) as HTMLElement | null)?.focus();
                  }
                }}
                tabIndex={interval === option ? 0 : -1}
                data-option={option}
                className={cn(
                  "h-9 rounded-lg px-4 text-sm font-medium transition-[color,background-color,box-shadow] duration-200 ease-calm focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none",
                  interval === option
                    ? "bg-card text-foreground shadow-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option === "monthly" ? "Monthly" : "Yearly"}
                {option === "annual" && saving > 0 ? (
                  <span className="text-primary ml-1.5 text-xs">Save {saving}%</span>
                ) : null}
              </button>
            ))}
          </div>
        </div>

        <TrialBanner signedIn={signedIn} />

        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {CARDS.map((id) => (
            <PlanCard
              key={id}
              plan={PLANS[id]}
              interval={interval}
              featured={id === FEATURED}
              signedIn={signedIn}
            />
          ))}
        </div>

        {/*
          * Every one of these is behaviour that exists: the 80% warning is
          * sent by maybeWarnAboutQuota, and reserve_sorting_unit refuses
          * rather than overspending, which leaves the mail in the inbox.
          */}
        <p className="text-muted-foreground mt-5 text-sm text-pretty">
          No automatic extra charges. We warn you before your allowance runs
          out. At the limit, sorting pauses and new mail stays in your inbox.
        </p>

        <p className="text-muted-foreground mt-2 text-sm text-pretty">
          Prices in USD. Cancel any time and keep your plan until the end of
          the period. Team is priced per seat &mdash;{" "}
          <Link href="#teams" className="text-foreground underline underline-offset-4">
            what a team workspace includes
          </Link>
          .
        </p>

        <p className="sr-only" aria-live="polite">
          {interval === "annual"
            ? "Showing yearly prices, billed once a year."
            : "Showing monthly prices."}
        </p>

        <EnterpriseBand />
      </div>
    </section>
  );
}

/**
 * The way in, stated once.
 *
 * The trial is a hundred emails that never refill, which is easy to misread
 * as a hundred a month. Saying "one time" here — and only here — is what
 * keeps that clear without the word appearing on every card.
 */
function TrialBanner({ signedIn }: { signedIn: boolean | null }) {
  const trial = PLANS.free.limits.emailsLifetime ?? 100;

  return (
    <div className="border-border bg-card mt-12 flex flex-col gap-4 rounded-2xl border p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
      <div className="max-w-xl">
        <h3 className="text-lg font-semibold tracking-tight">
          Try it on {trial} emails, free.
        </h3>
        <p className="text-muted-foreground mt-1 text-sm text-pretty">
          No credit card required. The {trial} emails are a one-time trial, not
          a monthly allowance &mdash; enough to watch it sort your real mail
          and judge whether the judgement is any good.
        </p>
      </div>
      <Button
        size="lg"
        className="shrink-0"
        nativeButton={false}
        data-cta="pricing-free"
        render={<Link href={signedIn ? "/app" : "/sign-up"} />}
      >
        {signedIn ? `Open ${BRAND.name}` : "Try free"}
        <ArrowRight data-icon="inline-end" />
      </Button>
    </div>
  );
}

function PlanCard({
  plan,
  interval,
  featured,
  signedIn,
}: {
  plan: PlanDefinition;
  interval: BillingInterval;
  featured: boolean;
  signedIn: boolean | null;
}) {
  const monthly = displayMonthlyCents(plan, interval);
  const yearly = priceCents(plan, "annual");
  const seat = plan.perSeat ? "/seat" : "";

  /**
   * The label names the action and the destination performs it. It used to
   * say "Choose Pro in Billing", which described our navigation rather than
   * what the person gets, and "Start free, then Pro", which promised a trial
   * and a purchase in one click without saying which was about to happen.
   *
   * The chosen plan rides along so it survives signing up: billing opens on
   * it rather than dropping somebody back at the top of a page they have
   * already read. Nothing is charged by arriving — the card is entered in
   * Stripe's own checkout, a step further on.
   */
  const billing = `/app/settings/billing?plan=${plan.id}`;
  const href = signedIn
    ? billing
    : `/sign-up?next=${encodeURIComponent(billing)}`;
  const label = `Get ${plan.name}`;

  return (
    <article
      aria-labelledby={`plan-${plan.id}`}
      className={cn(
        "bg-card relative flex flex-col rounded-2xl border p-6",
        featured
          ? "border-primary/60 shadow-lift ring-primary/15 ring-4"
          : "border-border shadow-card",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id={`plan-${plan.id}`} className="text-lg font-semibold tracking-tight">
          {plan.name}
        </h3>
        {featured ? (
          <span className="bg-accent text-accent-foreground rounded-md px-2 py-0.5 text-xs font-medium">
            For everyday email
          </span>
        ) : null}
      </div>
      <p className="text-muted-foreground mt-1 min-h-10 text-sm text-pretty">
        {AUDIENCE[plan.id]}
      </p>
      <p className="mt-1 text-sm font-medium tabular-nums">{allowanceLine(plan)}</p>

      <div className="mt-5">
        <p className="flex items-baseline gap-1">
          <span className="text-[2.25rem] leading-none font-semibold tracking-[-0.03em] tabular-nums">
            {formatCents(monthly ?? 0)}
          </span>
          <span className="text-muted-foreground text-sm">{`${seat}/month`}</span>
        </p>
        <p className="text-muted-foreground mt-2 min-h-5 text-sm tabular-nums">
          {interval === "annual" && yearly !== null
            ? `${formatCents(yearly)}${plan.perSeat ? " per seat" : ""}, billed once a year`
            : `Billed monthly${plan.perSeat ? ", per seat" : ""}`}
        </p>
      </div>

      <Button
        size="lg"
        variant={featured ? "default" : "outline"}
        className="mt-6 w-full"
        nativeButton={false}
        data-cta={`pricing-${plan.id}`}
        render={<Link href={href} />}
      >
        {label}
        {featured ? <ArrowRight data-icon="inline-end" /> : null}
      </Button>

      <ul className="border-border mt-6 space-y-2.5 border-t pt-6">
        {plan.features.slice(0, 3).map((feature) => (
          <li key={feature} className="flex gap-2.5 text-sm">
            <Check className="text-primary mt-0.5 size-4 shrink-0" />
            <span className="text-pretty">{feature}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function EnterpriseBand() {
  const plan = PLANS.enterprise;
  return (
    <div className="border-border bg-background mt-10 flex flex-col gap-6 rounded-2xl border p-6 sm:p-8 md:flex-row md:items-center md:justify-between">
      <div className="max-w-2xl">
        <h3 className="text-lg font-semibold tracking-tight">
          {plan.name}{" "}
          <span className="text-muted-foreground font-normal">&middot; priced per agreement</span>
        </h3>
        <p className="text-muted-foreground mt-1 text-sm text-pretty">
          {plan.features.join(". ")}. Seat count, region and the SLA all
          change the price, so we quote it rather than list it.
        </p>
      </div>
      <Button
        variant="outline"
        size="lg"
        className="shrink-0"
        nativeButton={false}
        data-cta="pricing-enterprise"
        render={
          <a
            href={`mailto:${BRAND.salesEmail}?subject=${encodeURIComponent("Enterprise enquiry")}`}
          />
        }
      >
        Contact sales
      </Button>
    </div>
  );
}
