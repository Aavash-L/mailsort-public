"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  PLANS,
  SELF_SERVE_PLANS,
  annualSavingPercent,
  chargeSummary,
  displayMonthlyCents,
  exhaustedMessage,
  formatCents,
  priceCents,
} from "@/lib/billing/plans";
import { BRAND } from "@/lib/brand";
import { TeamsExplainerCompact } from "@/components/marketing/teams-explainer";
import { COLUMNS, ROWS, Value } from "@/components/marketing/plan-comparison";
import { AppPage, PageHeader, Panel, Section, StatusPill } from "@/components/app-shell/page";
import { cn } from "@/lib/utils";
import type { BillingInterval, QuotaState } from "@/lib/billing/plans";
import type { BillingPlan, OrgRole } from "@/lib/db/types";

/** Cheapest first, so a move along this list is an upgrade or a downgrade. */
const RANK: Record<BillingPlan, number> = {
  free: 0,
  pro: 1,
  creator: 2,
  team: 3,
  enterprise: 4,
};

const number = new Intl.NumberFormat("en-US");

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

export function BillingSettings({
  orgId,
  orgName,
  role,
  currentPlan,
  quota,
  aiQuota,
  billingConfigured,
  cancelAtPeriodEnd,
  periodEnd,
  seats,
  memberCount,
  currentInterval,
  status,
  hasSubscription,
  hasCustomer,
  preselect = null,
}: {
  orgId: string;
  orgName: string;
  role: OrgRole;
  currentPlan: BillingPlan;
  quota: QuotaState;
  aiQuota: QuotaState;
  billingConfigured: boolean;
  cancelAtPeriodEnd: boolean;
  periodEnd: string | null;
  seats: number;
  memberCount: number;
  currentInterval: "monthly" | "annual" | null;
  status: string;
  /** A live Stripe subscription, so a plan change moves it rather than adding one. */
  hasSubscription: boolean;
  /** A Stripe customer exists, so the portal has something to show. */
  hasCustomer: boolean;
  /** Chosen on the pricing page and carried through signup. */
  preselect?: BillingPlan | null;
}) {
  const router = useRouter();
  const [interval, setInterval] = useState<BillingInterval>(
    currentInterval ?? "monthly",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  const isOwner = role === "owner";
  const plan = PLANS[currentPlan];
  const granted = status === "manual_grant";

  async function go(path: string, body: Record<string, unknown>, key: string) {
    setBusy(key);
    setError(null);
    try {
      const response = await fetch(`/api/billing/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");

      // Two shapes, because the server decides which Stripe flow this was: a
      // url to send them to, or a plan already changed in place.
      if (json.changed) {
        router.refresh();
        setBusy(null);
        return;
      }
      if (typeof json.url !== "string") {
        throw new Error("Billing did not send us anywhere. Nothing was charged.");
      }
      window.location.href = json.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(null);
      // The plans are a long way below the alert, and an error you cannot see
      // is indistinguishable from a button that did nothing.
      errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  const statusPill =
    currentPlan === "free"
      ? { tone: "neutral" as const, label: "Free allowance" }
      : granted
        ? { tone: "active" as const, label: "Granted plan" }
        : cancelAtPeriodEnd
          ? { tone: "attention" as const, label: "Cancels at period end" }
          : status === "active" || status === "trialing"
            ? { tone: "active" as const, label: status === "trialing" ? "Trial" : "Active" }
            : {
                tone: "attention" as const,
                label: sentence(status.replace(/_/g, " ")),
              };

  const cadence =
    currentPlan === "free"
      ? "No card on file"
      : granted
        ? "Not billed"
        : currentInterval === "annual"
          ? "Yearly"
          : currentInterval === "monthly"
            ? "Monthly"
            : "—";

  return (
    <AppPage>
      <PageHeader
        title="Billing"
        description={`Plan, usage and payments for ${orgName}.`}
        actions={
          isOwner && billingConfigured && hasCustomer ? (
            <Button
              variant="outline"
              size="lg"
              disabled={busy !== null}
              onClick={() => go("portal", { orgId }, "portal")}
            >
              {busy === "portal" ? "Opening…" : "Manage subscription"}
              <ExternalLink data-icon="inline-end" />
            </Button>
          ) : null
        }
      />

      <div ref={errorRef} className="scroll-mt-24">
        {error ? (
          <Alert variant="destructive" className="mb-6">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      {!billingConfigured ? (
        <Alert className="mb-6">
          <AlertDescription>
            Billing isn&apos;t connected on this deployment, so everyone is on
            the free plan. Nothing to pay and nothing to cancel.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-10">
        {/* Account first: what they have, and what happens next. */}
        <Section id="overview" title="Current plan">
          <Panel>
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xl font-semibold tracking-tight">{plan.name}</p>
                  <StatusPill tone={statusPill.tone}>
                    {statusPill.label}
                  </StatusPill>
                </div>
                <p className="text-muted-foreground mt-1 text-sm text-pretty">{plan.blurb}</p>
              </div>
              {!isOwner ? (
                <p className="text-muted-foreground text-sm sm:text-right">
                  Only an owner can change billing.
                </p>
              ) : null}
            </div>

            <dl className="border-border grid grid-cols-2 overflow-hidden border-t sm:grid-cols-4">
              <Fact label="Billing" value={cadence} />
              <Fact
                label={cancelAtPeriodEnd ? "Ends" : "Renews"}
                value={
                  currentPlan === "free" || granted || !periodEnd
                    ? "—"
                    : longDate(periodEnd)
                }
              />
              <Fact
                label="Seats"
                value={
                  plan.perSeat
                    ? `${seats}${granted ? "" : " paid"} · ${memberCount} member${memberCount === 1 ? "" : "s"}`
                    : "1 person"
                }
              />
              <Fact
                label="Price"
                value={
                  currentPlan === "free"
                    ? "$0"
                    : granted
                      ? "Granted"
                      : priceLabel(currentPlan, currentInterval, seats)
                }
              />
            </dl>

            <div className="border-border border-t p-4">
              <RenewalNotice
                plan={currentPlan}
                periodEnd={periodEnd}
                cancelAtPeriodEnd={cancelAtPeriodEnd}
                interval={currentInterval}
                status={status}
                seats={seats}
              />
            </div>
          </Panel>
        </Section>

        <Section
          id="usage"
          title="Usage"
          description="Emails sorted, and the plain-English assistant, are counted separately."
        >
          <Panel className="divide-border grid divide-y md:grid-cols-2 md:divide-x md:divide-y-0">
            <EmailUsage
              quota={quota}
              // The date the allowance comes back, which is the billing date
              // rather than the first of the month.
              renewsAt={currentPlan === "free" || !periodEnd ? null : longDate(periodEnd)}
              pooled={PLANS[currentPlan].perSeat && seats > 1}
            />
            <AiAllowance quota={aiQuota} />
          </Panel>
        </Section>

        <Section
          id="change-plan"
          title="Change plan"
          description={
            hasSubscription
              ? "Changes apply to your current subscription, and Stripe prorates the difference."
              : "Paid plans state how many emails they sort, and catch up on the last " +
                `${PLANS.pro.limits.backfillWindowDays} days.`
          }
          actions={
            <div className="bg-muted inline-flex rounded-lg p-1" role="group" aria-label="Billing period">
              {(["monthly", "annual"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={interval === option}
                  onClick={() => setInterval(option)}
                  className={cn(
                    "focus-visible:ring-ring/40 h-8 rounded-md px-3 text-sm font-medium transition-[color,background-color,box-shadow] duration-150 outline-none focus-visible:ring-3",
                    interval === option
                      ? "bg-card text-foreground shadow-card"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option === "annual" ? (
                    <>
                      Yearly{" "}
                      <span className="text-primary text-xs">
                        save {annualSavingPercent(PLANS.pro)}%
                      </span>
                    </>
                  ) : (
                    "Monthly"
                  )}
                </button>
              ))}
            </div>
          }
        >
          <div className="grid items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <PlanOption
              planId="free"
              interval={interval}
              currentPlan={currentPlan}
              memberCount={memberCount}
              action={
                currentPlan === "free"
                  ? { label: "Current plan", disabled: true }
                  : hasSubscription
                    ? {
                        label: "Cancel to switch",
                        disabled: true,
                        note: "To move to Free, cancel in Manage subscription. You keep your plan until the period ends.",
                      }
                    : { label: "Not selectable", disabled: true }
              }
            />
            {SELF_SERVE_PLANS.map((planId) => {
              const chosen = planId === preselect;
              const current = planId === currentPlan;
              // Without a subscription (free, or a granted plan) every choice
              // starts a new paid checkout, so "downgrade" would mislead.
              const verb =
                currentPlan === "free" || RANK[planId] > RANK[currentPlan]
                  ? "Upgrade to"
                  : hasSubscription
                    ? "Downgrade to"
                    : "Subscribe to";
              const label = current
                ? "Current plan"
                : !isOwner
                  ? "Owners only"
                  : !billingConfigured
                    ? "Unavailable"
                    : busy === planId
                      ? "Opening…"
                      : `${verb} ${PLANS[planId].name}`;
              return (
                <PlanOption
                  key={planId}
                  planId={planId}
                  chosen={chosen}
                  interval={interval}
                  currentPlan={currentPlan}
                  memberCount={memberCount}
                  action={{
                    label,
                    disabled: current || !isOwner || !billingConfigured || busy !== null,
                    primary: !current && planId === "pro" && RANK[currentPlan] < RANK.pro,
                    onClick: () =>
                      go(
                        "checkout",
                        {
                          orgId,
                          plan: planId,
                          interval,
                          seats: PLANS[planId].perSeat ? memberCount : undefined,
                        },
                        planId,
                      ),
                  }}
                />
              );
            })}
          </div>

          <div className="space-y-2 pt-2">
            <Disclosure title="Compare plan limits">
              <div className="overflow-x-auto" tabIndex={0} aria-label="Plan limits" data-scroll-x>
                <table className="w-full min-w-xl border-collapse text-sm">
                  <caption className="sr-only">Plan limits compared</caption>
                  <thead>
                    <tr className="border-border border-b">
                      <th scope="col" className="py-2 pr-4 text-left font-medium">
                        <span className="sr-only">Limit</span>
                      </th>
                      {COLUMNS.map((id) => (
                        <th
                          key={id}
                          scope="col"
                          className={cn(
                            "px-3 py-2 text-center font-semibold",
                            id === currentPlan && "text-primary",
                          )}
                        >
                          {PLANS[id].name}
                          {id === currentPlan ? <span className="sr-only"> (current)</span> : null}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {ROWS.map((row) => (
                      <tr key={row.label} className="border-border border-b last:border-0">
                        <th scope="row" className="py-2.5 pr-4 text-left font-normal">
                          {row.label}
                        </th>
                        {COLUMNS.map((id) => (
                          <td key={id} className="px-3 py-2.5 text-center">
                            <Value cell={row.value(PLANS[id])} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Disclosure>

            <Disclosure title="What Team adds">
              <p className="text-muted-foreground mb-3 text-sm text-pretty">
                Team is not the same product billed for more people. It is a
                second workspace a group shares, alongside everyone&apos;s
                personal one.
              </p>
              <TeamsExplainerCompact />
            </Disclosure>

            <EnterpriseRow
              orgName={orgName}
              memberCount={memberCount}
              current={currentPlan === "enterprise"}
            />
          </div>
        </Section>

        <p className="text-muted-foreground max-w-3xl text-xs leading-relaxed text-pretty">
          Prices in USD. Cancel any time from Manage subscription &mdash; you keep
          everything until the period ends. The free allowance is one-time and
          does not refill; when it runs out sorting stops, nothing is deleted,
          and nothing is billed without you choosing a plan.
        </p>
      </div>
    </AppPage>
  );
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function priceLabel(
  plan: BillingPlan,
  interval: "monthly" | "annual" | null,
  seats: number,
): string {
  const summary = chargeSummary(PLANS[plan], interval ?? "monthly", seats);
  if (!summary) return "—";
  return `${formatCents(summary.totalCents)}/${summary.cadence === "year" ? "yr" : "mo"}`;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-border -mt-px -ml-px border-t border-l px-5 py-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium break-words tabular-nums">{value}</dd>
    </div>
  );
}

function Meter({
  label,
  quota,
  unit,
}: {
  label: string;
  quota: QuotaState;
  unit: string;
}) {
  if (quota.limit === null) return null;
  const pct = Math.min(100, Math.round((quota.used / quota.limit) * 100));
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">
          {Math.min(quota.used, quota.limit)} of {quota.limit} {unit}
        </span>
      </div>
      <Progress
        value={pct}
        aria-label={`${label}: ${Math.min(quota.used, quota.limit)} of ${quota.limit}`}
        className={quota.exhausted ? "[&_[data-slot=progress-indicator]]:bg-attention-dot" : undefined}
      />
    </div>
  );
}

/**
 * The meter, and the three things somebody needs from it: how much of the
 * allowance is gone, when it comes back, and — said plainly — that going over
 * never costs them money. It reads from the same quota the sorter enforces,
 * so the number here is the number that stops the mail.
 */
function EmailUsage({
  quota,
  renewsAt,
  pooled,
}: {
  quota: QuotaState;
  renewsAt: string | null;
  pooled: boolean;
}) {
  const warning = quota.limit !== null && !quota.exhausted && quota.used / quota.limit >= 0.8;

  return (
    <div className="space-y-2 p-5">
      <h3 className="text-sm font-semibold">
        Emails sorted{pooled ? " — shared across your workspace" : ""}
      </h3>
      {quota.limit === null ? (
        <p className="text-muted-foreground text-sm tabular-nums">
          <span className="text-foreground text-lg font-semibold">{number.format(quota.used)}</span>{" "}
          sorted this period. Your allowance is the one agreed with you.
        </p>
      ) : (
        <>
          <Meter
            label={
              quota.kind === "lifetime"
                ? "Free trial (one time)"
                : "This billing period"
            }
            quota={quota}
            unit="emails"
          />
          <p className="text-sm tabular-nums">
            {number.format(quota.used)} of {number.format(quota.limit)} emails sorted
            {quota.kind === "lifetime" ? "" : " this billing period"}.
          </p>

          {quota.exhausted ? (
            <p className="text-destructive text-xs text-pretty">
              {exhaustedMessage(quota)} New mail is staying in your inbox and
              nothing already filed has moved.
            </p>
          ) : warning ? (
            <p className="text-xs text-pretty">
              You have used {Math.round((quota.used / quota.limit) * 100)}% of this
              {quota.kind === "lifetime" ? " trial" : " period's allowance"}.{" "}
              {number.format(quota.remaining ?? 0)} left.
            </p>
          ) : (
            <p className="text-muted-foreground text-xs text-pretty">
              {number.format(quota.remaining ?? 0)} left
              {quota.kind === "lifetime"
                ? ". The free trial is one-time and doesn't refill."
                : renewsAt
                  ? `, renewing on ${renewsAt}.`
                  : "."}
            </p>
          )}

          <p className="text-muted-foreground text-xs text-pretty">
            There are no automatic overage charges: at the limit sorting
            pauses, and nothing is billed unless you change plan yourself.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Onboarding chat and the rule editor call a model that costs real money, so
 * they have an allowance of their own. Shown rather than hidden: finding out
 * a limit exists by hitting it is the worst way to learn about it.
 */
function AiAllowance({ quota }: { quota: QuotaState }) {
  return (
    <div className="space-y-2 p-5">
      <h3 className="text-sm font-semibold">Ask Mailsort messages</h3>
      {quota.limit === null ? (
        <p className="text-muted-foreground text-sm tabular-nums">
          {number.format(quota.used)} used. Your plan&apos;s allowance is the one
          agreed with you.
        </p>
      ) : (
        <>
          <Meter
            label={quota.kind === "lifetime" ? "One-time allowance" : "This month"}
            quota={quota}
            unit="messages"
          />
          <p className="text-muted-foreground text-xs text-pretty">
            {quota.exhausted
              ? quota.kind === "lifetime"
                ? "Used up. Upgrade for a monthly allowance. Sorting carries on either way."
                : "Refills when your period rolls over. Sorting carries on either way."
              : `${quota.remaining} left.`}{" "}
            Spent when you describe a change in plain English or talk to the
            setup assistant. Sorting mail doesn&apos;t use them.
          </p>
        </>
      )}
    </div>
  );
}

function PlanOption({
  planId,
  interval,
  currentPlan,
  memberCount,
  chosen = false,
  action,
}: {
  planId: BillingPlan;
  interval: BillingInterval;
  currentPlan: BillingPlan;
  memberCount: number;
  /** Arrived here having picked this one; say so rather than losing it. */
  chosen?: boolean;
  action: {
    label: string;
    disabled: boolean;
    primary?: boolean;
    note?: string;
    onClick?: () => void;
  };
}) {
  const plan = PLANS[planId];
  const current = planId === currentPlan;
  const monthly = displayMonthlyCents(plan, interval);
  const unit = plan.perSeat ? "/seat" : "";
  // On the annual plan the headline is a monthly figure, but the money leaves
  // in one lump — so the lump is always written underneath.
  const yearly = interval === "annual" ? priceCents(plan, "annual") : null;
  const charge = chargeSummary(plan, interval, memberCount);

  return (
    <div
      // Scrolled to on arrival, so a choice made on the pricing page is still
      // on screen after signing up rather than somewhere below the fold.
      ref={(node) => {
        if (chosen && !current) node?.scrollIntoView({ block: "center" });
      }}
      className={cn(
        "bg-card flex h-full flex-col rounded-xl border p-4",
        current
          ? "border-primary ring-primary/15 ring-2"
          : chosen
            ? "border-primary/60 ring-primary/10 ring-2"
            : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">{plan.name}</p>
        {current ? (
          <StatusPill tone="active">Current</StatusPill>
        ) : chosen ? (
          <span className="text-primary text-xs font-medium">You picked this</span>
        ) : planId === "pro" ? (
          <span className="text-muted-foreground text-xs">For everyday email</span>
        ) : null}
      </div>

      <p className="mt-2 flex items-baseline gap-0.5">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">
          {monthly === null ? "$0" : formatCents(monthly)}
        </span>
        <span className="text-muted-foreground text-sm">
          {monthly === null ? "" : `${unit}/mo`}
        </span>
      </p>
      <p className="text-muted-foreground min-h-8 text-xs text-pretty tabular-nums">
        {monthly === null
          ? plan.blurb
          : yearly !== null
            ? `${formatCents(yearly)}${plan.perSeat ? " per seat" : ""} billed once a year${
                charge && charge.seats > 1 ? ` · ${formatCents(charge.totalCents)}/yr for ${charge.seats}` : ""
              }`
            : `Billed monthly${
                charge && plan.perSeat && charge.seats > 1
                  ? ` · ${formatCents(charge.totalCents)}/mo for ${charge.seats} seats`
                  : ""
              }`}
      </p>

      <ul className="mt-3 flex-1 space-y-1.5 text-sm">
        {plan.features.map((feature) => (
          <li key={feature} className="flex gap-2">
            <Check className="text-primary mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="text-pretty">{feature}</span>
          </li>
        ))}
      </ul>

      <Button
        className="mt-4 w-full"
        variant={action.primary ? "default" : "outline"}
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {action.label}
      </Button>
      {action.note ? (
        <p className="text-muted-foreground mt-2 text-xs text-pretty">{action.note}</p>
      ) : null}
    </div>
  );
}

function Disclosure({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="bg-card border-border group rounded-xl border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown
          className="text-muted-foreground size-4 transition-transform duration-200 group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="border-border border-t px-4 py-4">{children}</div>
    </details>
  );
}

/**
 * Enterprise is deliberately not a checkout button. Seat count, region and the
 * SLA all move the number, and the DPA and security review are part of what is
 * being bought — none of that survives being clicked through.
 */
function EnterpriseRow({
  orgName,
  memberCount,
  current,
}: {
  orgName: string;
  memberCount: number;
  current: boolean;
}) {
  const plan = PLANS.enterprise;

  const subject = encodeURIComponent(`Enterprise enquiry — ${orgName}`);
  const body = encodeURIComponent(
    [
      `Company: ${orgName}`,
      `Approximate seats: ${memberCount}`,
      "",
      "What we'd need:",
      "- [ ] SSO / SAML",
      "- [ ] SCIM provisioning",
      "- [ ] Audit log export",
      "- [ ] Data residency (region: ...)",
      "- [ ] Signed DPA",
      "- [ ] Uptime SLA",
      "",
      "Anything else:",
    ].join("\n"),
  );

  return (
    <div className="bg-card border-border flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {plan.name}
          {current ? <StatusPill tone="active">Current</StatusPill> : null}
          <span className="text-muted-foreground font-normal">· priced per agreement</span>
        </p>
        <p className="text-muted-foreground mt-0.5 text-xs text-pretty">
          {plan.features.slice(1).join(" · ")}
        </p>
      </div>
      <Button
        variant="outline"
        className="shrink-0"
        nativeButton={false}
        render={
          <a href={`mailto:${BRAND.salesEmail}?subject=${subject}&body=${body}`} />
        }
      >
        Contact sales
      </Button>
    </div>
  );
}

/**
 * When money moves, and how much. People check a billing page for one of two
 * reasons: to find out what they are about to be charged, or to stop it. Both
 * answers belong above the fold.
 */
function RenewalNotice({
  plan,
  periodEnd,
  cancelAtPeriodEnd,
  interval,
  status,
  seats,
}: {
  plan: BillingPlan;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  interval: "monthly" | "annual" | null;
  status: string;
  seats: number;
}) {
  if (plan === "free") {
    return (
      <p className="text-muted-foreground text-sm text-pretty">
        You&apos;re not paying anything, and there&apos;s no card on file.
      </p>
    );
  }

  // A plan granted by hand has no Stripe period to report, and pretending
  // otherwise would put a made-up date in front of someone.
  if (status === "manual_grant") {
    return (
      <p className="text-muted-foreground text-sm text-pretty">
        <span className="text-foreground font-medium">Granted plan.</span> This
        plan was granted directly, so there&apos;s nothing to renew and no card
        on file.
      </p>
    );
  }

  if (!periodEnd) return null;

  const date = new Date(periodEnd);
  const when = longDate(periodEnd);
  const days = Math.max(
    0,
    Math.ceil((date.getTime() - Date.now()) / 86_400_000),
  );

  const definition = PLANS[plan];
  const cents =
    interval === "annual" ? definition.annualCents : definition.monthlyCents;
  const total = cents === null ? null : (cents * (definition.perSeat ? seats : 1)) / 100;

  if (cancelAtPeriodEnd) {
    return (
      <p className="text-sm text-pretty">
        <span className="font-medium">Ends {when}</span> &mdash; {days} day
        {days === 1 ? "" : "s"} left. You keep everything on {definition.name}{" "}
        until then, and won&apos;t be charged again.
      </p>
    );
  }

  return (
    <div>
      <p className="text-sm text-pretty">
        <span className="font-medium">Renews {when}</span>
        {total !== null ? (
          <>
            {" "}
            for{" "}
            <span className="tabular-nums">${total.toFixed(2)}</span>
            {definition.perSeat && seats > 1 ? ` (${seats} seats)` : ""}
          </>
        ) : null}
        {interval === "annual" ? ", billed yearly" : ""}. Cancel any time before
        then and you keep everything until the period ends.
      </p>
      {status !== "active" && status !== "trialing" ? (
        <p className="text-muted-foreground mt-1 text-xs">
          Subscription status: {status.replace(/_/g, " ")}
        </p>
      ) : null}
    </div>
  );
}
