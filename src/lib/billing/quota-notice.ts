import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { BRAND } from "@/lib/brand";
import { PLANS, type QuotaState } from "./plans";

export { exhaustedMessage } from "./plans";

/**
 * Telling somebody their allowance is running out, once.
 *
 * The warning goes at four fifths, which is early enough to upgrade before
 * anything stops and late enough not to nag. It is sent once per allowance
 * period: a mailbox sorting all day would otherwise send one an hour, and a
 * warning that arrives hourly is noise, not a warning.
 *
 * Deduplication uses the same claim_alert the reconnect notice uses, keyed on
 * the period, so the next period warns again and a retried job does not.
 */

export const WARN_AT = 0.8;

export async function maybeWarnAboutQuota(params: {
  orgId: string;
  quota: QuotaState;
  periodStart: string;
}): Promise<{ warned: boolean }> {
  if (params.quota.limit === null || params.quota.limit === 0) return { warned: false };
  const used = params.quota.used / params.quota.limit;
  if (used < WARN_AT) return { warned: false };
  // At the limit there is a message in the app saying so; a second email on
  // top of the warning is piling on.
  if (params.quota.exhausted) return { warned: false };

  const db = createAdminSupabase();
  const { data: firstTime } = await db.rpc("claim_alert", {
    p_key: `quota80:${params.orgId}:${params.periodStart}`,
  });
  if (!firstTime) return { warned: false };

  const owner = await ownerOf(params.orgId);
  if (!owner?.email) return { warned: false };

  const plan = PLANS[params.quota.plan];
  const lifetime = params.quota.kind === "lifetime";

  await sendEmail({
    to: owner.email,
    subject: lifetime
      ? `You have sorted ${params.quota.used} of your ${params.quota.limit} free emails`
      : `${BRAND.name}: ${percent(used)} of this period's sorting used`,
    text: [
      owner.name ? `Hi ${owner.name.split(" ")[0]},` : "Hi,",
      "",
      lifetime
        ? `Your free trial sorts ${params.quota.limit} emails in total, and ${params.quota.used} of those are used.`
        : `Your ${plan.name} plan sorts ${params.quota.limit.toLocaleString()} emails a period, and ${params.quota.used.toLocaleString()} are used.`,
      "",
      lifetime
        ? "When the trial is used up, sorting pauses and new mail simply stays in your inbox. Nothing already filed moves, and nothing is deleted."
        : "If you reach the allowance, sorting pauses until the period renews. New mail stays in your inbox, nothing already filed moves, and you are never charged extra automatically.",
      "",
      `See where you are: ${appUrl()}/app/settings/billing`,
      "",
      `— ${BRAND.name}`,
    ].join("\n"),
  });

  return { warned: true };
}

function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
}

async function ownerOf(orgId: string): Promise<{ email: string; name: string | null } | null> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("memberships")
    .select("role,users!inner(email,full_name)")
    .eq("org_id", orgId)
    .eq("role", "owner")
    .limit(1)
    .returns<Array<{ role: string; users: { email: string; full_name: string | null } }>>();

  const owner = data?.[0]?.users;
  return owner ? { email: owner.email, name: owner.full_name } : null;
}
