import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { recordAudit } from "@/lib/audit";
import { randomToken } from "@/lib/oauth/pkce";
import { publicEnv } from "@/lib/env";
import { canAddMember } from "@/lib/billing/limits";
import type { Invitation, Org, OrgRole, User } from "@/lib/db/types";

/**
 * Teams. A personal user is an org of one and never sees any of this; the
 * moment someone invites a colleague, the same structures carry both.
 */

export interface Member {
  userId: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  role: OrgRole;
  joinedAt: string;
}

export async function listMembers(orgId: string): Promise<Member[]> {
  // Asked as the caller, so RLS decides whether they may see this roster.
  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from("memberships")
    .select("role, created_at, user_id, users!inner(id,email,full_name,avatar_url)")
    .eq("org_id", orgId)
    .order("created_at", { ascending: true })
    .returns<
      Array<{
        role: OrgRole;
        created_at: string;
        user_id: string;
        users: Pick<User, "id" | "email" | "full_name" | "avatar_url">;
      }>
    >();

  return (data ?? []).map((row) => ({
    userId: row.user_id,
    email: row.users.email,
    fullName: row.users.full_name,
    avatarUrl: row.users.avatar_url,
    role: row.role,
    joinedAt: row.created_at,
  }));
}

export async function createTeam(params: {
  name: string;
  kind?: Org["kind"];
}): Promise<{ orgId: string } | { error: string }> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("create_team_org", {
    p_name: params.name,
    p_kind: params.kind ?? "business",
  });
  if (error || !data) return { error: error?.message ?? "Could not create team" };
  return { orgId: data as unknown as string };
}

export interface InviteResult {
  invitation: Invitation;
  /** The link to send. We do not email it; the inviter shares it. */
  url: string;
}

export async function inviteMember(params: {
  orgId: string;
  email: string;
  role: OrgRole;
  invitedBy: string;
  request?: Request;
}): Promise<InviteResult | { error: string }> {
  const verdict = await canAddMember(params.orgId);
  if (!verdict.allowed) {
    return { error: verdict.reason ?? "Your plan does not allow that" };
  }

  const db = createAdminSupabase();
  const email = params.email.trim().toLowerCase();

  const { data: existing } = await db
    .from("memberships")
    .select("id, users!inner(email)")
    .eq("org_id", params.orgId)
    .returns<Array<{ id: string; users: { email: string } }>>();

  if ((existing ?? []).some((m) => m.users.email.toLowerCase() === email)) {
    return { error: "They are already on this team" };
  }

  // Re-inviting refreshes the link rather than stacking up invitations the
  // user would have to reason about.
  const { data, error } = await db
    .from("invitations")
    .upsert(
      {
        org_id: params.orgId,
        email,
        role: params.role,
        token: randomToken(32),
        invited_by: params.invitedBy,
        status: "pending",
        expires_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      },
      { onConflict: "org_id,email" },
    )
    .select("*")
    .single<Invitation>();

  if (error || !data) {
    return { error: error?.message ?? "Could not create that invitation" };
  }

  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.invitedBy,
    action: "member.invited",
    targetType: "invitation",
    targetId: data.id,
    metadata: { email, role: params.role },
    request: params.request,
  });

  return { invitation: data, url: invitationUrl(data.token) };
}

export function invitationUrl(token: string): string {
  return `${publicEnv.appUrl.replace(/\/$/, "")}/invite/${token}`;
}

export async function revokeInvitation(params: {
  invitationId: string;
  orgId: string;
  actorUserId: string;
}): Promise<void> {
  const db = createAdminSupabase();
  await db
    .from("invitations")
    .update({ status: "revoked" })
    .eq("id", params.invitationId)
    .eq("org_id", params.orgId);

  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    action: "member.invite_revoked",
    targetType: "invitation",
    targetId: params.invitationId,
  });
}

export async function changeRole(params: {
  orgId: string;
  userId: string;
  role: OrgRole;
  actorUserId: string;
}): Promise<{ ok: true } | { error: string }> {
  const supabase = await createServerSupabase();
  // Asked as the caller so RLS enforces "admins only", and the last-owner
  // trigger enforces the rest.
  const { error } = await supabase
    .from("memberships")
    .update({ role: params.role })
    .eq("org_id", params.orgId)
    .eq("user_id", params.userId);

  if (error) return { error: humanise(error.message) };

  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    action: "member.role_changed",
    targetType: "user",
    targetId: params.userId,
    metadata: { role: params.role },
  });
  return { ok: true };
}

export async function removeMember(params: {
  orgId: string;
  userId: string;
  actorUserId: string;
}): Promise<{ ok: true } | { error: string }> {
  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from("memberships")
    .delete()
    .eq("org_id", params.orgId)
    .eq("user_id", params.userId);

  if (error) return { error: humanise(error.message) };

  await recordAudit({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    action: "member.removed",
    targetType: "user",
    targetId: params.userId,
  });
  return { ok: true };
}

export async function acceptInvitation(
  token: string,
): Promise<{ orgId: string } | { error: string }> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("accept_invitation", {
    p_token: token,
  });
  if (error) return { error: humanise(error.message) };
  return { orgId: data as unknown as string };
}

export async function listPendingInvitations(
  orgId: string,
): Promise<Invitation[]> {
  const supabase = await createServerSupabase();
  // Via the function, not a bare select: an invitation that has passed its
  // expiry is still marked 'pending', because accept_invitation's attempt to
  // correct that is rolled back by the exception it raises immediately after.
  const { data } = await supabase.rpc("pending_invitations", {
    p_org_id: orgId,
  });
  return (data as unknown as Invitation[]) ?? [];
}

/** Postgres exception text is not something to show a person verbatim. */
function humanise(message: string): string {
  if (/at least one owner/i.test(message)) {
    return "Someone has to stay an owner. Promote another member first.";
  }
  if (/row-level security/i.test(message)) {
    return "You do not have permission to do that.";
  }
  return message;
}
