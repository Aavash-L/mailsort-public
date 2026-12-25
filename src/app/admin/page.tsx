import { notFound } from "next/navigation";
import { AlertTriangle, CheckCircle2, CircleDot, XCircle } from "lucide-react";
import { getSessionUser } from "@/lib/auth/session";
import { isAdminAddress } from "@/lib/email/send";
import { isVerified } from "@/lib/signup/gate";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  BANNER_AT,
  CLOSE_AT,
  GOOGLE_SLOT_CAP,
  WARN_AT,
  googleSlots,
} from "@/lib/google/slots";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { listGrants } from "@/lib/billing/grant";
import { listPeople } from "@/lib/admin/metrics";
import { GrantPlan } from "@/components/admin/grant-plan";
import { AdminNav } from "@/components/admin/admin-nav";
import { Members } from "@/components/admin/members";
import { imapServiceHealth } from "@/lib/imap/service";
import { spendToday } from "@/lib/billing/ai-ceiling";
import type { DecisionStatus } from "@/lib/db/types";

export const metadata = { title: "Admin", robots: { index: false, follow: false } };

/**
 * Operational view, for whoever runs this rather than whoever uses it.
 * Gated on an address list in the environment: a role in the database would
 * be one more thing to get wrong, and this needs no per-user granularity.
 *
 * Everything here answers "is it working right now?". Anything that needs a
 * decision — money, verification, a dead app password — is meant to be
 * visible without reading a log.
 */
export default async function AdminPage() {
  const user = await getSessionUser();
  // Same answer as any unknown page, signed in or not, so its existence is
  // not advertised. A redirect to sign-in would say there is something here.
  if (!user || !isAdminAddress(user.email)) notFound();
  // Belt and braces on an address claim. Today every operator address is
  // already registered, so nobody else can take one — but the first time a
  // second operator is added to the list before they have signed up, the
  // address is unclaimed and whoever registers it first would walk in here.
  if (!(await isVerified(user.id))) notFound();

  const db = createAdminSupabase();
  const since = dayAgo();
  const liveMailboxes = () =>
    db.from("mailboxes").select("id", { count: "exact", head: true }).neq("status", "disconnected");
  const decisionsSince = (status: DecisionStatus) =>
    db
      .from("email_decisions")
      .select("id", { count: "exact", head: true })
      .eq("status", status)
      .gte("created_at", since);

  const [
    slots,
    granted,
    people,
    health,
    spend,
    waiting,
    gmailBoxes,
    outlookBoxes,
    imapBoxes,
    attention,
    sorted,
    review,
    failed,
    runningBackfills,
    paying,
    pollState,
  ] = await Promise.all([
    googleSlots(),
    listGrants(),
    listPeople(),
    imapServiceHealth(),
    spendToday(),
    db.from("waitlist").select("id", { count: "exact", head: true }).then((r) => r.count ?? 0),
    liveMailboxes().eq("provider", "gmail").then((r) => r.count ?? 0),
    liveMailboxes().eq("provider", "outlook").then((r) => r.count ?? 0),
    liveMailboxes().eq("provider", "imap").then((r) => r.count ?? 0),
    db
      .from("mailboxes")
      .select("id,email_address,provider,provider_account_id,status,last_error")
      .eq("status", "needs_reauth")
      .returns<
        Array<{
          id: string;
          email_address: string;
          provider: string;
          provider_account_id: string;
          status: string;
          last_error: string | null;
        }>
      >()
      .then((r) => r.data ?? []),
    decisionsSince("applied").then((r) => r.count ?? 0),
    decisionsSince("review").then((r) => r.count ?? 0),
    decisionsSince("failed").then((r) => r.count ?? 0),
    db
      .from("backfill_jobs")
      .select("id", { count: "exact", head: true })
      .in("status", ["queued", "running"])
      .then((r) => r.count ?? 0),
    db
      .from("billing")
      .select("id", { count: "exact", head: true })
      .neq("plan", "free")
      .then((r) => r.count ?? 0),
    // The poller's own bookkeeping. Credentials are deliberately unreadable
    // from here: not even the service role may see an app password.
    db
      .from("imap_poll_state")
      .select("mailbox_id,last_polled_at,consecutive_failures,last_error")
      .returns<
        Array<{
          mailbox_id: string;
          last_polled_at: string | null;
          consecutive_failures: number;
          last_error: string | null;
        }>
      >()
      .then((r) => r.data ?? []),
  ]);

  const percent = slots.unlimited
    ? 0
    : Math.min(100, Math.round((slots.used / GOOGLE_SLOT_CAP) * 100));

  const stalest = longestSincePoll(pollState);
  const pollingTrouble = pollState.filter((row) => row.consecutive_failures > 0);
  const imapNeedingPassword = attention.filter((m) => m.provider === "imap");

  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12">
      <AdminNav current="/admin" />

      <div className="space-y-6">
        {slots.showBanner && !slots.signupsOpen ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription className="text-pretty">
              <span className="font-medium">Gmail signups are closed.</span> The
              cap is reached and new Google accounts are going to the waitlist.
              Only OAuth verification reopens this &mdash; the limit cannot be
              reset. Outlook and Yahoo are unaffected.
            </AlertDescription>
          </Alert>
        ) : slots.showBanner ? (
          <Alert>
            <AlertTriangle />
            <AlertDescription className="text-pretty">
              <span className="font-medium">
                Past {BANNER_AT} Gmail slots &mdash; start verification now.
              </span>{" "}
              Brand review then a CASA assessment takes weeks, and signups close
              automatically at {CLOSE_AT}.
            </AlertDescription>
          </Alert>
        ) : null}

        {attention.length > 0 ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription className="space-y-1 text-pretty">
              <span className="font-medium">
                {attention.length === 1
                  ? "A mailbox has stopped sorting."
                  : `${attention.length} mailboxes have stopped sorting.`}
              </span>
              {attention.map((mailbox) => (
                <span key={mailbox.id} className="block text-sm">
                  {mailbox.email_address} &mdash;{" "}
                  {mailbox.provider === "imap"
                    ? "needs a new app password"
                    : "needs reconnecting"}
                  {mailbox.last_error ? `: ${mailbox.last_error}` : ""}
                </span>
              ))}
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Last 24 hours</CardTitle>
            <CardDescription className="text-pretty">
              What the sorter has done since yesterday, across every mailbox.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4 text-sm tabular-nums sm:grid-cols-4">
              <Stat label="Filed" value={sorted} />
              <Stat label="Sent to review" value={review} />
              <Stat label="Failed" value={failed} attention={failed > 0} />
              <Stat label="Backfills running" value={runningBackfills} />
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Today&apos;s AI spend</CardTitle>
            <CardDescription className="text-pretty">
              What the model has cost us today, against the daily ceilings.
              A ceiling pauses sorting until tomorrow; it is our own safety
              net and has nothing to do with a customer&apos;s allowance.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4 text-sm tabular-nums">
              <div>
                <dt className="text-muted-foreground text-xs">Spent today</dt>
                <dd className="text-lg">{dollars(spend.globalMicros)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-xs">Daily ceiling</dt>
                <dd className="text-lg">
                  {spend.globalCapMicros === null ? "none set" : dollars(spend.globalCapMicros)}
                </dd>
              </div>
            </dl>
            {spend.globalCapMicros !== null && spend.globalMicros >= spend.globalCapMicros * 0.8 ? (
              <p className="text-destructive mt-3 text-xs">
                Past four fifths of the daily ceiling. Sorting pauses for
                everyone when it is reached.
              </p>
            ) : null}
            <p className="text-muted-foreground mt-3 text-xs text-pretty">
              Set with AI_DAILY_GLOBAL_LIMIT_USD and AI_DAILY_ORG_LIMIT_USD.
              Unset means no ceiling.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Yahoo and other IMAP mail</CardTitle>
            <CardDescription className="text-pretty">
              These mailboxes are polled by services/imap-poller on Fly rather
              than pushed by a webhook. If it is down, they stop sorting
              silently, which is why it is on this page.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="flex items-center gap-2 text-sm">
              {health.ok ? (
                <CheckCircle2 className="size-4" aria-hidden="true" />
              ) : health.configured ? (
                <XCircle className="size-4" aria-hidden="true" />
              ) : (
                <CircleDot className="size-4" aria-hidden="true" />
              )}
              <span className="font-medium">
                {health.ok ? "Poller online" : health.configured ? "Poller unreachable" : "Yahoo is switched off"}
              </span>
              <span className="text-muted-foreground">
                {health.configured
                  ? health.detail
                  : "IMAP_SERVICE_URL is unset, so Yahoo does not appear on the connect page."}
              </span>
            </p>

            <dl className="grid grid-cols-2 gap-4 text-sm tabular-nums sm:grid-cols-3">
              <Stat label="Connected" value={imapBoxes} />
              <Stat
                label="Need a password"
                value={imapNeedingPassword.length}
                attention={imapNeedingPassword.length > 0}
              />
              <Stat
                label="Polls failing"
                value={pollingTrouble.length}
                attention={pollingTrouble.length > 0}
              />
            </dl>

            <p className="text-muted-foreground text-xs text-pretty">
              {pollState.length === 0
                ? "No mailbox has been polled yet."
                : `Longest since a successful poll: ${describeAge(stalest)}. Polls run every two minutes per mailbox.`}
              {pollingTrouble[0]?.last_error
                ? ` Last error: ${pollingTrouble[0].last_error}.`
                : ""}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Gmail slots</CardTitle>
            <CardDescription className="text-pretty">
              {slots.unlimited
                ? "Verified. Google no longer caps how many accounts may connect."
                : "Distinct Google accounts that have ever authorised. Google does not return a slot when someone leaves, so this only ever rises."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {slots.unlimited ? (
              <p className="text-2xl font-semibold tracking-tight">Unlimited</p>
            ) : (
              <>
                <p className="text-2xl font-semibold tracking-tight tabular-nums">
                  {slots.used}{" "}
                  <span className="text-muted-foreground text-base font-normal">
                    / {GOOGLE_SLOT_CAP} used
                  </span>
                </p>
                <Progress value={percent} />
                <dl className="text-muted-foreground grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div>
                    <dt>Warn</dt>
                    <dd className={slots.used >= WARN_AT ? "text-foreground" : ""}>
                      {WARN_AT}
                    </dd>
                  </div>
                  <div>
                    <dt>Banner</dt>
                    <dd className={slots.used >= BANNER_AT ? "text-foreground" : ""}>
                      {BANNER_AT}
                    </dd>
                  </div>
                  <div>
                    <dt>Signups close</dt>
                    <dd className={!slots.signupsOpen ? "text-foreground" : ""}>
                      {CLOSE_AT}
                    </dd>
                  </div>
                </dl>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Members &mdash; {people.length}</CardTitle>
            <CardDescription className="text-pretty">
              Everyone with an account, worst news first. &ldquo;Seen&rdquo; is
              their last sign-in: a server cannot tell that somebody has signed
              out, only when they last signed in.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Members people={people} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Give someone a plan</CardTitle>
            <CardDescription className="text-pretty">
              Sets the plan on their workspace without charging them. Nothing
              touches Stripe, and their billing page says the plan was granted
              rather than inventing a renewal date.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <GrantPlan granted={granted} people={people} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Connected mailboxes</CardTitle>
            <CardDescription className="text-pretty">
              Everything except disconnected ones. &ldquo;Paid&rdquo; counts
              workspaces above Free, granted plans included.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4 text-sm tabular-nums sm:grid-cols-5">
              <Stat label="Outlook" value={outlookBoxes} />
              <Stat label="Gmail" value={gmailBoxes} />
              <Stat label="Yahoo" value={imapBoxes} />
              <Stat label="Waitlist" value={waiting} />
              <Stat label="Paid" value={paying} />
            </dl>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function Stat({
  label,
  value,
  attention,
}: {
  label: string;
  value: number;
  attention?: boolean;
}) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className={`text-lg ${attention ? "text-destructive" : ""}`}>{value}</dd>
    </div>
  );
}

/** Clock reads live out here: calling one during render is impure. */
function dayAgo(): string {
  return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
}

function longestSincePoll(rows: Array<{ last_polled_at: string | null }>): number | undefined {
  const now = Date.now();
  return rows
    .map((row) => (row.last_polled_at ? now - Date.parse(row.last_polled_at) : null))
    .filter((age): age is number => age !== null)
    .sort((a, b) => b - a)[0];
}

function dollars(micros: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    micros / 1_000_000,
  );
}

function describeAge(ms: number | undefined): string {
  if (ms === undefined) return "never";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}
