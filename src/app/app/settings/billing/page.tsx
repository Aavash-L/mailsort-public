import { redirect } from "next/navigation";
import { getOrgContext, getSessionUser } from "@/lib/auth/session";
import { listMembers } from "@/lib/orgs/team";
import { billingFor, isBillingConfigured, quotaForOrg } from "@/lib/billing/stripe";
import { aiBudgetFor } from "@/lib/billing/ai-budget";
import { BillingSettings } from "@/components/settings/billing-settings";
import { SELF_SERVE_PLANS } from "@/lib/billing/plans";
import type { BillingPlan } from "@/lib/db/types";

export const metadata = { title: "Billing" };

/** The price id says which cadence they bought; the plan alone does not. */
function intervalOf(priceId: string | null | undefined): "monthly" | "annual" | null {
  if (!priceId) return null;
  const annual = [
    process.env.STRIPE_PRICE_PRO_ANNUAL,
    process.env.STRIPE_PRICE_CREATOR_ANNUAL,
    process.env.STRIPE_PRICE_TEAM_ANNUAL,
  ];
  return annual.includes(priceId) ? "annual" : "monthly";
}

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string; plan?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const { org: requested, plan: wanted } = await searchParams;

  /**
   * The plan somebody picked on the pricing page, carried through signup.
   * Checked against the plans that can actually be bought rather than
   * trusted: this only decides what is highlighted, but a value from a URL
   * should never reach the page unchecked.
   */
  const preselect = (SELF_SERVE_PLANS as readonly string[]).includes(wanted ?? "")
    ? (wanted as BillingPlan)
    : null;
  const context = await getOrgContext(requested);
  if (!context) redirect("/app");

  const [billing, quota, aiQuota, members] = await Promise.all([
    billingFor(context.org.id),
    quotaForOrg(context.org.id),
    aiBudgetFor(context.org.id),
    listMembers(context.org.id),
  ]);

  return (
    <BillingSettings
      orgId={context.org.id}
      orgName={context.org.name}
      role={context.role}
      currentPlan={billing?.plan ?? "free"}
      quota={quota}
      aiQuota={aiQuota}
      billingConfigured={isBillingConfigured()}
      cancelAtPeriodEnd={billing?.cancel_at_period_end ?? false}
      periodEnd={billing?.current_period_end ?? null}
      seats={billing?.seats ?? 1}
      memberCount={Math.max(1, members.length)}
      currentInterval={intervalOf(billing?.stripe_price_id)}
      status={billing?.status ?? "active"}
      hasSubscription={Boolean(billing?.stripe_subscription_id)}
      hasCustomer={Boolean(billing?.stripe_customer_id)}
      preselect={preselect}
    />
  );
}
