import { redirect } from "next/navigation";
import { getSessionUser, getOrgContext, listOrgs } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { limitsForOrg } from "@/lib/billing/limits";
import { quotaForOrg } from "@/lib/billing/stripe";
import { isVerified } from "@/lib/signup/gate";
import { MailboxOverview } from "@/components/mailbox/mailbox-overview";
import type { Mailbox } from "@/lib/db/types";

export const metadata = { title: "Mailboxes" };

export default async function AppHome() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const [orgContext, orgs] = await Promise.all([getOrgContext(), listOrgs()]);
  const supabase = await createServerSupabase();

  const { data: mailboxes } = await supabase
    .from("mailboxes")
    .select("*")
    .order("created_at", { ascending: true })
    .returns<Mailbox[]>();
  const connected = mailboxes ?? [];

  // Exact counts per mailbox, asked as the user so RLS still decides. A plain
  // select of every decision row stops at the API's row cap and undercounts.
  const count = (mailboxId: string, status: "applied" | "review") =>
    supabase
      .from("email_decisions")
      .select("id", { count: "exact", head: true })
      .eq("mailbox_id", mailboxId)
      .eq("status", status)
      .then((r) => [mailboxId, r.count ?? 0] as const);

  const [filed, review, limits, quota, verified] = await Promise.all([
    Promise.all(connected.map((m) => count(m.id, "applied"))),
    Promise.all(connected.map((m) => count(m.id, "review"))),
    orgContext ? limitsForOrg(orgContext.org.id) : null,
    orgContext ? quotaForOrg(orgContext.org.id) : null,
    // Someone who closed the verify tab lands back here with a Connect button
    // that will bounce them. Say so before they click it.
    isVerified(user.id),
  ]);

  return (
    <MailboxOverview
      email={user.email}
      verified={verified}
      mailboxes={connected}
      filed={new Map(filed)}
      review={new Map(review)}
      limits={limits}
      quota={quota}
      workspaceNames={
        orgs.length > 1 ? new Map(orgs.map((o) => [o.org.id, o.org.name])) : null
      }
    />
  );
}
