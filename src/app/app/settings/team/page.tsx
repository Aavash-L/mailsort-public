import { redirect } from "next/navigation";
import { getOrgContext, getSessionUser, listOrgs } from "@/lib/auth/session";
import { listMembers, listPendingInvitations } from "@/lib/orgs/team";
import { limitsForOrg } from "@/lib/billing/limits";
import { TeamSettings } from "@/components/settings/team-settings";

export const metadata = { title: "Team" };

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const { org: requested } = await searchParams;
  const context = await getOrgContext(requested);
  if (!context) redirect("/app");

  const [members, invitations, orgs, limits] = await Promise.all([
    listMembers(context.org.id),
    context.role === "member" ? [] : listPendingInvitations(context.org.id),
    listOrgs(),
    limitsForOrg(context.org.id),
  ]);

  return (
    <TeamSettings
      org={context.org}
      role={context.role}
      members={members}
      invitations={invitations}
      orgs={orgs.map((o) => ({ id: o.org.id, name: o.org.name, role: o.role }))}
      currentUserId={user.id}
      limits={limits}
    />
  );
}
