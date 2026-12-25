import { notFound } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { getSessionUser } from "@/lib/auth/session";
import { isAdminAddress } from "@/lib/email/send";
import { isVerified } from "@/lib/signup/gate";
import { aiSpend, salesMetrics, stripeSnapshot } from "@/lib/admin/metrics";
import { PLANS } from "@/lib/billing/plans";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AdminNav } from "@/components/admin/admin-nav";
import { BarChart, FunnelBars } from "@/components/admin/bar-chart";

export const metadata = { title: "Sales", robots: { index: false, follow: false } };

/**
 * Is it selling? Money comes from Stripe, because a row in our own billing
 * table can say "pro" without a card ever having been charged — a grant does
 * exactly that. Everything else comes from the database.
 */
export default async function SalesPage() {
  const user = await getSessionUser();
  if (!user || !isAdminAddress(user.email)) notFound();
  if (!(await isVerified(user.id))) notFound();

  const [metrics, money, ai] = await Promise.all([salesMetrics(30), stripeSnapshot(12), aiSpend(30)]);

  const paying = metrics.funnel.at(-1)?.value ?? 0;
  const accounts = metrics.funnel[0]?.value ?? 0;
  const conversion = accounts > 0 ? Math.round((paying / accounts) * 100) : 0;
  const grantedCount = metrics.plans.reduce((sum, row) => sum + row.granted, 0);

  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12">
      <AdminNav current="/admin/sales" />

      <div className="space-y-6">
        {money.configured && money.ok && money.activeSubscriptions === 0 && money.collectedCents === 0 ? (
          <Alert>
            <AlertTriangle />
            <AlertDescription className="text-pretty">
              <span className="font-medium">No card has ever been charged.</span>{" "}
              Stripe has no active Mailsort subscription, so checkout has never
              run end to end. One real purchase, refunded afterwards, is the cheapest way to
              find out whether it works.
            </AlertDescription>
          </Alert>
        ) : null}

        {money.configured && !money.ok ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription className="text-pretty">
              Stripe did not answer, so the money figures below are blank rather
              than wrong. {money.detail}
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Revenue</CardTitle>
            <CardDescription className="text-pretty">
              Straight from Stripe, and only Mailsort: the account is shared
              with other products, so this counts a charge only when the
              customer is one Mailsort created and the price is one of ours. A
              granted plan is not revenue and is not counted here.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Money label="Monthly recurring" cents={money.mrrCents} />
              <Money label="Collected, 12 months" cents={money.collectedCents} />
              <div>
                <dt className="text-muted-foreground text-xs">Active subscriptions</dt>
                <dd className="text-2xl font-semibold tracking-tight tabular-nums">
                  {money.activeSubscriptions}
                </dd>
              </div>
            </dl>

            {money.configured ? (
              <BarChart
                data={money.revenue.map((point) => ({
                  label: monthName(point.month),
                  tick: point.month.slice(5),
                  value: point.value,
                }))}
                caption="Paid Mailsort invoices by month"
                format={(cents) => currency(cents)}
                empty="No Mailsort invoice has been paid yet, so there is nothing to plot."
              />
            ) : (
              <p className="text-muted-foreground text-sm">
                Stripe keys are not set on this deployment.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">From signup to paying</CardTitle>
            <CardDescription className="text-pretty">
              Where people stop. Each step is a share of the one above it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <FunnelBars steps={metrics.funnel} />
            <p className="text-muted-foreground text-xs text-pretty">
              {conversion}% of accounts are on a paid plan
              {grantedCount > 0
                ? `, though ${grantedCount} of those ${grantedCount === 1 ? "is a grant" : "are grants"} rather than a sale`
                : ""}
              .
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Last {metrics.days} days</CardTitle>
            <CardDescription className="text-pretty">
              New accounts, and mail actually filed. Two charts rather than two
              lines: they share no scale, and one axis per measure is the only
              honest way to draw them.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-8">
            <BarChart
              data={metrics.signups.map((point) => ({
                label: dayName(point.day),
                tick: point.day.slice(8),
                value: point.value,
              }))}
              caption="New accounts per day"
              empty="Nobody has signed up in this window."
            />
            <BarChart
              data={metrics.filed.map((point) => ({
                label: dayName(point.day),
                tick: point.day.slice(8),
                value: point.value,
              }))}
              caption="Emails filed per day"
              empty="No mail has been filed in this window."
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">What the AI costs us</CardTitle>
            <CardDescription className="text-pretty">
              Estimated from our own counters at measured prices: $0.00106 a
              classification (Haiku) and $0.00515 a setup chat or rule edit
              (Sonnet). Anthropic publishes usage and cost for an organisation
              but never a remaining balance, so credits left cannot be shown
              here without inventing it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Money label="Last 30 days" cents={ai.cents30d} />
              <Money label="Since launch" cents={ai.centsAllTime} />
              <div>
                <dt className="text-muted-foreground text-xs">Model decisions</dt>
                <dd className="text-2xl font-semibold tracking-tight tabular-nums">
                  {ai.classificationsAllTime}
                </dd>
              </div>
            </dl>
            <p className="text-muted-foreground text-xs text-pretty">
              {ai.classifications30d} classifications in the last 30 days and{" "}
              {ai.conversationsAllTime} conversational requests all told. Rules
              and the sender cache decide most mail without asking the model,
              so this is far below one request per email.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Workspaces by plan</CardTitle>
          </CardHeader>
          <CardContent>
            {metrics.plans.length === 0 ? (
              <p className="text-muted-foreground text-sm">No workspaces yet.</p>
            ) : (
              <ul className="divide-border divide-y text-sm">
                {metrics.plans.map((row) => (
                  <li key={row.plan} className="flex items-center justify-between py-2">
                    <span>{PLANS[row.plan].name}</span>
                    <span className="tabular-nums">
                      {row.count}
                      {row.granted > 0 ? (
                        <span className="text-muted-foreground"> · {row.granted} granted</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function Money({ label, cents }: { label: string; cents: number }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-2xl font-semibold tracking-tight tabular-nums">{currency(cents)}</dd>
    </div>
  );
}

/** Prices are shown to the cent here too; a rounded figure hides a refund. */
function currency(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function monthName(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function dayName(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
