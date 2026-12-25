import Link from "next/link";
import { AlertTriangle, ArrowRight, Inbox, MailCheck } from "lucide-react";
import { ProviderButtons } from "@/components/auth/provider-buttons";
import { ProviderMark, providerName } from "@/components/mailbox/provider-mark";
import { AppPage, PageHeader, Panel, StatusPill } from "@/components/app-shell/page";
import { AddMailboxDialog, MailboxRowMenu } from "@/components/mailbox/mailbox-actions";
import { reconnectHref } from "@/components/mailbox/reconnect";
import { planFor } from "@/lib/billing/plans";
import { isSetupUnfinished } from "@/lib/onboarding/state";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { OrgLimits } from "@/lib/billing/limits";
import type { QuotaState } from "@/lib/billing/plans";
import type { Mailbox } from "@/lib/db/types";

const number = new Intl.NumberFormat("en-US");

/**
 * The mailboxes page, as a function of its data. The route loads; this only
 * renders, so every state it can be in can be looked at without a mailbox.
 */
export function MailboxOverview({
  email,
  verified,
  mailboxes,
  filed,
  review,
  limits,
  quota,
  workspaceNames,
}: {
  email: string;
  verified: boolean;
  mailboxes: Mailbox[];
  /** Messages filed per mailbox since it was connected (undone excluded). */
  filed: Map<string, number>;
  /** Messages currently waiting in Review, per mailbox. */
  review: Map<string, number>;
  limits: OrgLimits | null;
  quota: QuotaState | null;
  /** Only when the person belongs to more than one workspace. */
  workspaceNames: Map<string, string> | null;
}) {
  const plan = planFor(limits?.plan);
  const windowDays = plan.limits.backfillWindowDays;
  const capacity = limits
    ? `${limits.mailboxes.used} of ${limits.mailboxes.limit} mailbox${
        limits.mailboxes.limit === 1 ? "" : "es"
      } on ${plan.name}`
    : null;
  const freeStopped = Boolean(quota?.exhausted && quota.kind === "lifetime");

  const pending = mailboxes.find((m) => isSetupUnfinished(m.onboarding_state));
  const broken = mailboxes.find((m) => m.status === "needs_reauth");
  const nextAction = broken
    ? {
        title: `Reconnect ${broken.email_address}`,
        body: "Sorting is paused for this mailbox until access is renewed. Nothing was lost.",
        href: reconnectHref(broken),
        label: "Reconnect",
        external: true,
      }
    : pending
      ? {
          title: `Finish setting up ${pending.email_address}`,
          body: "Its folder plan is waiting. Nothing moves until you approve it.",
          href: `/app/onboarding/${pending.id}`,
          label: "Review folder plan",
          external: false,
        }
      : freeStopped
        ? {
            title: "Your free sorting allowance is used up",
            body:
              "Sorting has paused. New mail stays in your inbox, folders and filed mail are untouched, " +
              "and nothing is charged automatically. A paid plan starts it again.",
            href: "/app/settings/billing",
            label: "Compare plans",
            external: false,
          }
        : null;

  const totalFiled = [...filed.values()].reduce((a, b) => a + b, 0);
  const totalReview = [...review.values()].reduce((a, b) => a + b, 0);
  const sorting = mailboxes.filter(
    (m) =>
      m.sort_enabled &&
      m.status === "active" &&
      !isSetupUnfinished(m.onboarding_state) &&
      !freeStopped,
  ).length;

  return (
    <AppPage>
      <PageHeader
        title="Mailboxes"
        description="Manage how your connected accounts sort email."
        actions={
          mailboxes.length === 0 ? null : (
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <AddMailboxDialog
              canAdd={limits?.mailboxes.canAdd ?? true}
              verified={verified}
              capacity={capacity}
            >
              <ProviderButtons intent="connect" redirectTo="/app" />
            </AddMailboxDialog>
            {capacity ? (
              <p className="text-muted-foreground text-xs tabular-nums">{capacity}</p>
            ) : null}
          </div>
          )
        }
      />

      <div className="space-y-6">
        {verified ? null : (
          <Callout
            icon={<MailCheck className="size-4" />}
            title="Confirm your email to connect a mailbox"
            body={`We sent a six-digit code to ${email}.`}
            action={
              <Button nativeButton={false} render={<Link href="/verify" />}>
                Enter the code
              </Button>
            }
          />
        )}

        {nextAction ? (
          <Callout
            icon={<AlertTriangle className="size-4" />}
            title={nextAction.title}
            body={nextAction.body}
            action={
              <Button
                nativeButton={false}
                render={
                  <Link
                    href={nextAction.href}
                    prefetch={nextAction.external ? false : undefined}
                  />
                }
              >
                {nextAction.label}
                <ArrowRight data-icon="inline-end" />
              </Button>
            }
          />
        ) : null}

        {mailboxes.length === 0 ? (
          <Panel className="p-6 sm:p-8">
            <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] md:items-start">
              <div>
                <span className="bg-accent text-accent-foreground grid size-10 place-items-center rounded-lg">
                  <Inbox className="size-5" />
                </span>
                <h2 className="mt-4 text-lg font-semibold tracking-tight">
                  Connect your first mailbox
                </h2>
                <p className="text-muted-foreground mt-1 max-w-md text-sm leading-relaxed text-pretty">
                  {`Mailsort reads senders and subjects from the last ${windowDays} days and suggests folders. You review the plan, and nothing moves until you approve it.`}
                </p>
                <ol className="text-muted-foreground mt-5 space-y-2 text-sm">
                  {["Connect Outlook, Gmail or Yahoo", "Review the folder plan", "Approve, and sorting starts"].map(
                    (step, i) => (
                      <li key={step} className="flex items-center gap-2.5">
                        <span className="border-border text-foreground grid size-5 place-items-center rounded-full border text-[11px] font-semibold tabular-nums">
                          {i + 1}
                        </span>
                        {step}
                      </li>
                    ),
                  )}
                </ol>
              </div>
              {verified ? <ProviderButtons intent="connect" redirectTo="/app" /> : null}
            </div>
          </Panel>
        ) : (
          <>
            <dl className="border-border bg-card grid grid-cols-2 overflow-hidden rounded-xl border lg:grid-cols-4">
              <Stat label="Sorting now" value={`${sorting} of ${mailboxes.length}`} />
              <Stat label="Filed since connected" value={number.format(totalFiled)} />
              <Stat
                label="Waiting in Review"
                value={number.format(totalReview)}
                attention={totalReview > 0}
              />
              {quota?.kind === "lifetime" && quota.limit !== null ? (
                <Stat
                  label="Free emails used"
                  value={`${Math.min(quota.used, quota.limit)} of ${quota.limit}`}
                  meter={Math.min(100, Math.round((quota.used / quota.limit) * 100))}
                />
              ) : (
                <Stat label="Plan" value={plan.name} />
              )}
            </dl>

            <Panel className="overflow-hidden">
              <div className="border-border text-muted-foreground hidden grid-cols-[minmax(0,1fr)_9.5rem_8.5rem_11rem_6rem] gap-4 border-b px-4 py-2.5 text-xs font-medium md:grid">
                <span>Mailbox</span>
                <span>Status</span>
                <span className="text-right">Filed</span>
                <span>Review</span>
                <span className="sr-only">Actions</span>
              </div>
              <ul className="divide-border divide-y">
                {mailboxes.map((mailbox) => (
                  <MailboxRow
                    key={mailbox.id}
                    mailbox={mailbox}
                    filed={filed.get(mailbox.id) ?? 0}
                    review={review.get(mailbox.id) ?? 0}
                    workspace={workspaceNames?.get(mailbox.org_id) ?? null}
                    freeStopped={freeStopped}
                  />
                ))}
              </ul>
            </Panel>
          </>
        )}
      </div>
    </AppPage>
  );
}

function Callout({
  icon,
  title,
  body,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  action: React.ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 rounded-xl border border-attention-border bg-attention p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 gap-3">
        <span className="mt-0.5 text-attention-foreground" aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold break-words">{title}</p>
          <p className="text-muted-foreground mt-0.5 text-sm text-pretty">{body}</p>
        </div>
      </div>
      <div className="shrink-0 pl-7 sm:pl-0">{action}</div>
    </section>
  );
}

function Stat({
  label,
  value,
  attention = false,
  meter,
}: {
  label: string;
  value: string;
  attention?: boolean;
  meter?: number;
}) {
  return (
    <div className="border-border -mt-px -ml-px border-t border-l px-4 py-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd
        className={`mt-0.5 text-lg font-semibold tabular-nums ${attention ? "text-attention-foreground" : ""}`}
      >
        {value}
      </dd>
      {meter !== undefined ? (
        <Progress value={meter} className="mt-1.5" aria-label={label} />
      ) : null}
    </div>
  );
}

type RowStatus = {
  tone: "active" | "attention" | "neutral" | "danger";
  label: string;
  hint: string;
};

function statusOf(mailbox: Mailbox, freeStopped: boolean): RowStatus {
  if (mailbox.status === "needs_reauth") {
    return { tone: "attention", label: "Connection issue", hint: "Reconnect to resume" };
  }
  if (mailbox.status === "disconnected") {
    return { tone: "neutral", label: "Disconnected", hint: "No longer sorting" };
  }
  if (isSetupUnfinished(mailbox.onboarding_state)) {
    return { tone: "attention", label: "Setup unfinished", hint: "Plan not approved yet" };
  }
  if (!mailbox.sort_enabled || mailbox.status === "paused") {
    return { tone: "neutral", label: "Paused", hint: "New mail stays in the inbox" };
  }
  if (freeStopped) {
    return { tone: "attention", label: "Stopped", hint: "Free allowance used" };
  }
  return {
    tone: "active",
    label: "Active",
    hint: mailbox.sort_after_read ? "Files mail once read" : "Filing new mail",
  };
}

function MailboxRow({
  mailbox,
  filed,
  review,
  workspace,
  freeStopped,
}: {
  mailbox: Mailbox;
  filed: number;
  review: number;
  workspace: string | null;
  freeStopped: boolean;
}) {
  const unfinished = isSetupUnfinished(mailbox.onboarding_state);
  const openHref = unfinished ? `/app/onboarding/${mailbox.id}` : `/app/mailbox/${mailbox.id}`;
  const reviewHref = review > 0 && !unfinished ? `/app/mailbox/${mailbox.id}?tab=review` : null;
  const status = statusOf(mailbox, freeStopped);
  const provider = providerName(mailbox);
  const needsReauth = mailbox.status === "needs_reauth";

  const menu = (
    <MailboxRowMenu
      mailboxId={mailbox.id}
      address={mailbox.email_address}
      sortEnabled={mailbox.sort_enabled}
      canToggle={!needsReauth && !unfinished}
      reconnectHref={needsReauth ? reconnectHref(mailbox) : null}
      openHref={openHref}
      reviewHref={reviewHref}
    />
  );

  return (
    <li className="hover:bg-muted/40 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2.5 px-4 py-3.5 transition-colors duration-150 md:grid-cols-[minmax(0,1fr)_9.5rem_8.5rem_11rem_6rem] md:gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <span
          className="border-border bg-card grid size-9 shrink-0 place-items-center rounded-lg border"
          aria-hidden="true"
        >
          <ProviderMark mailbox={mailbox} />
        </span>
        <div className="min-w-0">
          <Link
            href={openHref}
            className="block truncate rounded-sm text-[0.9375rem] font-medium hover:underline hover:underline-offset-4"
            title={mailbox.email_address}
          >
            {mailbox.email_address}
          </Link>
          <p className="text-muted-foreground truncate text-xs">
            {provider}
            {mailbox.kind === "shared" ? " · Shared mailbox" : ""}
            {workspace ? ` · ${workspace}` : ""}
          </p>
        </div>
      </div>

      {/* On a phone the menu sits beside the name; status and counts wrap below. */}
      <div className="md:hidden">{menu}</div>

      <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-2 pl-12 md:contents">
        <div className="md:min-w-0">
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          <p className="text-muted-foreground mt-1 hidden truncate text-xs md:block">
            {status.hint}
          </p>
        </div>

        {unfinished ? (
          <p className="text-muted-foreground text-sm md:text-right">Not sorting yet</p>
        ) : (
          <p className="text-muted-foreground text-sm tabular-nums md:text-right">
            <span className="text-foreground font-medium">{number.format(filed)}</span>
            <span className="md:block md:text-xs"> filed since connected</span>
          </p>
        )}

        <div className="basis-full md:basis-auto">
          {reviewHref ? (
            <Button
              variant="outline"
              size="sm"
              className="border-attention-border bg-attention text-attention-foreground hover:border-attention-foreground/40 hover:bg-attention-soft"
              nativeButton={false}
              render={<Link href={reviewHref} />}
            >
              Review {number.format(review)} message{review === 1 ? "" : "s"}
            </Button>
          ) : (
            <span className="text-muted-foreground text-xs">
              {unfinished ? "Approve the plan first" : "Nothing to review"}
            </span>
          )}
        </div>
      </div>

      <div className="hidden items-center justify-end gap-1 md:flex">
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={<Link href={openHref} />}
          aria-label={`Open ${mailbox.email_address}`}
        >
          Open
        </Button>
        {menu}
      </div>
    </li>
  );
}
