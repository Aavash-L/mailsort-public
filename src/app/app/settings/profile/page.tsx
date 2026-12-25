import { redirect } from "next/navigation";
import { getOrgContext, getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { billingFor, quotaForOrg } from "@/lib/billing/stripe";
import { limitsForOrg } from "@/lib/billing/limits";
import { ProfileSettings } from "@/components/settings/profile-settings";
import type { User } from "@/lib/db/types";

export const metadata = { title: "Profile" };

export default async function ProfilePage() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const context = await getOrgContext();
  if (!context) redirect("/app");

  const supabase = await createServerSupabase();

  const [profile, billing, quota, limits, mailboxes, sorted] = await Promise.all([
    supabase
      .from("users")
      .select("*")
      .eq("id", user.id)
      .maybeSingle<User>()
      .then((r) => r.data),
    billingFor(context.org.id),
    quotaForOrg(context.org.id),
    limitsForOrg(context.org.id),
    supabase
      .from("mailboxes")
      .select("id", { count: "exact", head: true })
      .then((r) => r.count ?? 0),
    supabase
      .from("email_decisions")
      .select("id", { count: "exact", head: true })
      .eq("status", "applied")
      .then((r) => r.count ?? 0),
  ]);

  return (
    <ProfileSettings
      email={user.email}
      fullName={profile?.full_name ?? user.fullName}
      avatarUrl={profile?.avatar_url ?? user.avatarUrl}
      memberSince={profile?.created_at ?? new Date().toISOString()}
      orgName={context.org.name}
      role={context.role}
      plan={billing?.plan ?? "free"}
      quota={quota}
      limits={limits}
      mailboxCount={mailboxes}
      sortedAllTime={sorted}
    />
  );
}
