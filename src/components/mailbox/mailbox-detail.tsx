import Link from "next/link";
import { ChevronRight, FolderClosed } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { ProviderMark, providerName } from "@/components/mailbox/provider-mark";
import { AppPage, PageHeader, Panel, Section, StatusPill } from "@/components/app-shell/page";
import { BackfillProgressCard } from "@/components/mailbox/backfill-progress";
import { SortingToggle } from "@/components/mailbox/sorting-toggle";
import { ExpiryWarning, ReconnectButton } from "@/components/mailbox/reconnect";
import { InboxPreference } from "@/components/mailbox/inbox-preference";
import { SortTiming } from "@/components/mailbox/sort-timing";
import { ResortButton } from "@/components/mailbox/resort-button";
import { StartOverButton } from "@/components/mailbox/start-over-button";
import { DisconnectButton } from "@/components/mailbox/disconnect-button";
import { ActivityFeed } from "@/components/mailbox/activity-feed";
import { CorrectionPrompts } from "@/components/mailbox/correction-prompts";
import { AskMailsortButton } from "@/components/assistant/assistant";
import type { BackfillProgress } from "@/lib/sorting/backfill";
import type { Correction, EmailDecision, Folder, Mailbox, Rule } from "@/lib/db/types";

const number = new Intl.NumberFormat("en-US");
const TABS = ["review", "activity", "rules", "folders"] as const;
type Tab = (typeof TABS)[number];

/** Not every rule files mail somewhere, so not every rule has a folder. */
function describeRuleAction(rule: Rule): string {
  if (rule.action.type === "skip") return "Left in your inbox, untouched";
  if (rule.action.type === "review") return "Review";
  return rule.action.folder_path ?? "";
}

export function MailboxDetail({
  mailbox,
  folders,
  rules,
  backfill,
  decisions,
  corrections,
  review,
  reviewCount,
  filedCount,
  testingMode,
  tab,
  windowDays,
}: {
  mailbox: Mailbox;
  folders: Folder[];
  rules: Rule[];
  backfill: BackfillProgress | null;
  decisions: EmailDecision[];
  corrections: Correction[];
  review: EmailDecision[];
  reviewCount: number;
  filedCount: number;
  testingMode: boolean;
  tab?: string;
  /** The plan's catch-up window, for explaining what is never filed. */
  windowDays: number;
}) {
  const managed = folders.filter((f) => f.kind !== "system");
  const needsReauth = mailbox.status === "needs_reauth";
  // One pass over a mailbox at a time; the route refuses a second anyway, so
  // the button greys out rather than offering something that will be denied.
  const backfillRunning =
    backfill?.status === "running" ||
    backfill?.status === "queued" ||
    backfill?.status === "paused";
  const provider = providerName(mailbox);
  // Mail waiting for a decision comes first; otherwise, what happened lately.
  const initial: Tab = TABS.includes(tab as Tab)
    ? (tab as Tab)
    : reviewCount > 0
      ? "review"
      : "activity";

  const status = needsReauth
    ? { tone: "attention" as const, label: "Connection issue", hint: "Sorting is paused until you reconnect." }
    : mailbox.sort_enabled
      ? {
          tone: "active" as const,
          label: "Active",
          hint: mailbox.sort_after_read
            ? "Mail is filed once you've read it."
            : "New mail is filed as it arrives.",
        }
      : { tone: "neutral" as const, label: "Paused", hint: "New mail stays in your inbox. Nothing already filed moves back." };

  return (
    <AppPage>
      <nav aria-label="Breadcrumb" className="text-muted-foreground mb-4 flex items-center gap-1 text-sm">
        <Link href="/app" className="hover:text-foreground rounded-sm transition-colors duration-150">
          Mailboxes
        </Link>
        <ChevronRight className="size-3.5" aria-hidden="true" />
        <span className="text-foreground truncate" aria-current="page">
          {mailbox.email_address}
        </span>
      </nav>

      <PageHeader
        eyebrow={
          <div className="flex flex-wrap items-center gap-2">
            <span className="border-border bg-card grid size-7 place-items-center rounded-md border" aria-hidden="true">
              <ProviderMark mailbox={mailbox} size="sm" />
            </span>
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
            {reviewCount > 0 ? (
              <StatusPill tone="attention">{number.format(reviewCount)} in Review</StatusPill>
            ) : null}
          </div>
        }
        title={<span className="break-all">{mailbox.email_address}</span>}
        description={
          <>
            {provider}
            {mailbox.kind === "shared" ? " shared mailbox" : ""} · {status.hint}
          </>
        }
        actions={
          needsReauth ? (
            <ReconnectButton mailbox={mailbox} />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {/*
                * Beside the pause switch, because the two answers to "why is
                * my mail not in folders" are "sorting is off" and "that mail
                * was already looked at". Hidden until setup is finished: the
                * first catch-up is already doing this.
                */}
              {mailbox.onboarding_state === "ready" ? (
                <ResortButton
                  mailboxId={mailbox.id}
                  windowDays={windowDays}
                  sortAfterRead={mailbox.sort_after_read}
                  disabled={!mailbox.sort_enabled || backfillRunning}
                />
              ) : null}
              <SortingToggle
                mailboxId={mailbox.id}
                enabled={mailbox.sort_enabled}
                needsReauth={needsReauth}
              />
            </div>
          )
        }
      />

      <div className="space-y-4">
        <ExpiryWarning mailbox={mailbox} testingMode={testingMode} />
        <BackfillProgressCard mailboxId={mailbox.id} initial={backfill} />
        <CorrectionPrompts mailboxId={mailbox.id} corrections={corrections} />
      </div>

      <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Tabs defaultValue={initial} className="min-w-0 gap-4">
          <div className="border-border -mx-4 overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
            <TabsList variant="line" className="h-10! gap-4">
              <TabsTrigger value="review" className="flex-none px-0.5 text-sm">
                Review
                {reviewCount > 0 ? (
                  <span className="rounded-md bg-attention-soft px-1.5 text-xs font-semibold text-attention-foreground tabular-nums">
                    {number.format(reviewCount)}
                  </span>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="activity" className="flex-none px-0.5 text-sm">
                Activity
              </TabsTrigger>
              <TabsTrigger value="rules" className="flex-none px-0.5 text-sm">
                Rules
                <span className="text-muted-foreground text-xs tabular-nums">{rules.length}</span>
              </TabsTrigger>
              <TabsTrigger value="folders" className="flex-none px-0.5 text-sm">
                Folders
                <span className="text-muted-foreground text-xs tabular-nums">{managed.length}</span>
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="review">
            <Section
              title="Waiting in Review"
              description={
                reviewCount > 50
                  ? `Showing the newest 50 of ${number.format(reviewCount)}. Mailsort puts mail here when it isn't confident enough to file it.`
                  : "Mailsort puts mail here when it isn't confident enough to file it. Move each message in your mail app, or undo it here."
              }
            >
              {review.length ? (
                <ActivityFeed mailboxId={mailbox.id} decisions={review} />
              ) : (
                <Empty>Nothing waiting. You&apos;re all caught up.</Empty>
              )}
            </Section>
          </TabsContent>

          <TabsContent value="activity">
            <Section
              title="Recent activity"
              description={`The newest 50 decisions, with the reason for each. ${number.format(filedCount)} filed since connected.`}
            >
              <ActivityFeed mailboxId={mailbox.id} decisions={decisions} />
            </Section>
          </TabsContent>

          <TabsContent value="rules" className="space-y-6">
            <Section
              title="Change how mail is sorted"
              description="Describe it in plain English. You'll see a preview before anything is applied."
            >
              <div className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-muted-foreground text-sm text-pretty">
                  Try &ldquo;put anything from Stripe in Payments&rdquo; or
                  &ldquo;rename Receipts to Purchases&rdquo;. Ask Mailsort is
                  also on every page, bottom right.
                </p>
                <AskMailsortButton mailboxId={mailbox.id} className="shrink-0" />
              </div>
            </Section>
            <Section
              title="Rules"
              description="Rules always win over the AI's judgement."
            >
              {rules.length ? (
                <Panel>
                  <ul className="divide-border divide-y">
                    {rules.map((rule) => (
                      <li key={rule.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
                        <span className="min-w-0 font-medium break-words">{rule.name}</span>
                        <span className="text-muted-foreground flex items-center gap-2">
                          {rule.origin === "learned" ? (
                            <span className="bg-muted rounded px-1.5 text-xs">Learned</span>
                          ) : null}
                          <span className="break-words">→ {describeRuleAction(rule)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : (
                <Empty>No rules yet.</Empty>
              )}
            </Section>
          </TabsContent>

          <TabsContent value="folders">
            <Section
              title="Folders"
              description="Nothing is ever deleted — only moved."
            >
              {managed.length ? (
                <Panel>
                  <ul className="divide-border divide-y">
                    {managed.map((folder) => (
                      <li key={folder.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                        <FolderClosed className="text-primary size-4 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 break-words">{folder.path}</span>
                        {folder.kind === "review" ? (
                          <span className="text-muted-foreground text-xs">Uncertain mail</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : (
                <Empty>No folders yet.</Empty>
              )}
            </Section>
          </TabsContent>
        </Tabs>

        <aside className="space-y-4" aria-label="Mailbox settings">
          <Panel className="p-4">
            <h2 className="text-sm font-semibold">Summary</h2>
            <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-2 text-sm">
              <dt className="text-muted-foreground">Status</dt>
              <dd>{status.label}</dd>
              <dt className="text-muted-foreground">Filed since connected</dt>
              <dd className="tabular-nums">{number.format(filedCount)}</dd>
              <dt className="text-muted-foreground">In Review</dt>
              <dd className="tabular-nums">{number.format(reviewCount)}</dd>
              <dt className="text-muted-foreground">Folders</dt>
              <dd className="tabular-nums">{managed.length}</dd>
              <dt className="text-muted-foreground">Rules</dt>
              <dd className="tabular-nums">{rules.length}</dd>
              {mailbox.connected_at ? (
                <>
                  <dt className="text-muted-foreground">Connected</dt>
                  <dd>
                    {new Date(mailbox.connected_at).toLocaleDateString(undefined, {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </dd>
                </>
              ) : null}
            </dl>
          </Panel>

          <SortTiming
            mailboxId={mailbox.id}
            sortAfterRead={mailbox.sort_after_read}
            windowDays={windowDays}
          />

          <InboxPreference
            mailboxId={mailbox.id}
            provider={mailbox.provider}
            keepInInbox={mailbox.keep_in_inbox}
          />

          {mailbox.provider === "imap" ? (
            <Panel className="p-4">
              <h2 className="text-sm font-semibold">App password</h2>
              <p className="text-muted-foreground mt-1 mb-2 text-xs text-pretty">
                If you deleted the app password in {provider}, or sorting stopped with a
                sign-in error, make a new one and paste it here. The old one is replaced.
              </p>
              <Button
                size="sm"
                variant="outline"
                nativeButton={false}
                render={<Link href={`/app/mailbox/${mailbox.id}/app-password`} />}
              >
                Update app password
              </Button>
            </Panel>
          ) : null}

          {/*
            * Above Disconnect, because disconnecting was what people reached
            * for when what they wanted was to plan again — and on Gmail that
            * spends an OAuth slot that never comes back.
            */}
          <Panel className="p-4">
            <h2 className="text-sm font-semibold">Start over</h2>
            <p className="text-muted-foreground mt-1 mb-2 text-xs text-pretty">
              Plan your folders again from scratch. Reads your mailbox as it is
              now; nothing moves until you approve.
            </p>
            <StartOverButton
              mailboxId={mailbox.id}
              windowDays={windowDays}
              disabled={needsReauth || backfillRunning}
            />
          </Panel>

          <Panel className="p-4">
            <h2 className="text-sm font-semibold">Disconnect</h2>
            <p className="text-muted-foreground mt-1 mb-2 text-xs text-pretty">
              Stops sorting and destroys the stored permission. No mail is
              deleted.
            </p>
            <DisconnectButton mailboxId={mailbox.id} emailAddress={mailbox.email_address} />
          </Panel>
        </aside>
      </div>
    </AppPage>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="border-border text-muted-foreground rounded-xl border border-dashed px-4 py-8 text-center text-sm text-pretty">
      {children}
    </p>
  );
}
