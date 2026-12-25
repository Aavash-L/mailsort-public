import "server-only";

import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Membership, Org, OrgRole, User } from "@/lib/db/types";
import type { EmailOtpType } from "@supabase/supabase-js";
import type { VerifiedIdentity } from "@/lib/oauth/providers";

export interface SessionUser {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from("users")
    .select("id,email,full_name,avatar_url")
    .eq("id", user.id)
    .maybeSingle<Pick<User, "id" | "email" | "full_name" | "avatar_url">>();

  return {
    id: user.id,
    email: profile?.email ?? user.email ?? "",
    fullName: profile?.full_name ?? null,
    avatarUrl: profile?.avatar_url ?? null,
  };
}

export async function requireSessionUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new Error("UNAUTHENTICATED");
  return user;
}

export interface OrgContext {
  org: Org;
  role: OrgRole;
}

/**
 * The org a request acts within. Personal users only ever have one; team
 * members get their personal org unless a specific org is requested.
 */
export async function getOrgContext(
  orgId?: string,
): Promise<OrgContext | null> {
  const supabase = await createServerSupabase();
  const query = supabase
    .from("memberships")
    .select("role, org_id, orgs!inner(*)")
    .order("created_at", { ascending: true });

  if (orgId) query.eq("org_id", orgId);

  const { data } = await query.limit(1).maybeSingle<
    Pick<Membership, "role" | "org_id"> & { orgs: Org }
  >();
  if (!data) return null;
  return { org: data.orgs, role: data.role };
}

export async function listOrgs(): Promise<OrgContext[]> {
  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from("memberships")
    .select("role, orgs!inner(*)")
    .order("created_at", { ascending: true })
    .returns<Array<{ role: OrgRole; orgs: Org }>>();
  return (data ?? []).map((row) => ({ org: row.orgs, role: row.role }));
}

/**
 * Turns a provider-verified identity into a Supabase session.
 *
 * We run our own OAuth flow (so we can keep the refresh token and add extra
 * mailboxes later without re-authenticating the app session), then hand the
 * verified email to Supabase Auth via a single-use link that we redeem
 * server-side. The link never leaves this process.
 */
export async function establishSessionForIdentity(
  identity: VerifiedIdentity,
): Promise<{ userId: string; isNewUser: boolean }> {
  const admin = createAdminSupabase();
  const metadata = {
    full_name: identity.name,
    avatar_url: identity.avatarUrl,
    email: identity.email,
  };

  const existingId = await findAuthUserIdByEmail(identity.email);
  let isNewUser = false;

  if (existingId) {
    // The provider vouched for this address, so make sure Auth agrees. An
    // unconfirmed account cannot redeem a magic link.
    await admin.auth.admin.updateUserById(existingId, {
      email_confirm: true,
      user_metadata: metadata,
    });
  } else {
    const created = await admin.auth.admin.createUser({
      email: identity.email,
      email_confirm: true,
      user_metadata: metadata,
    });
    // A race, or a row missing from public.users, can make this collide with
    // an account that already exists. That is fine — carry on and link it.
    if (created.error && !isAlreadyRegistered(created.error.message)) {
      throw new Error(`Could not create account: ${created.error.message}`);
    }
    isNewUser = !created.error;
  }

  const link = await admin.auth.admin.generateLink({
    type: "magiclink",
    email: identity.email,
  });
  if (link.error) {
    throw new Error(`Could not start session: ${link.error.message}`);
  }

  const tokenHash = link.data?.properties?.hashed_token;
  if (!tokenHash) throw new Error("Could not start session: no token issued");

  /**
   * GoTrue decides for itself what kind of token it minted — a brand new
   * address yields a `signup` token even when you asked for a magiclink — and
   * verifyOtp rejects the wrong type. Trust what it reports.
   */
  const verificationType = (link.data?.properties?.verification_type ??
    "magiclink") as EmailOtpType;

  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.verifyOtp({
    type: verificationType,
    token_hash: tokenHash,
  });
  if (error || !data.user) {
    throw new Error(`Could not start session: ${error?.message ?? "no user"}`);
  }

  // Keep the profile fresh on every sign-in.
  await admin
    .from("users")
    .update({ full_name: identity.name, avatar_url: identity.avatarUrl })
    .eq("id", data.user.id);

  return { userId: data.user.id, isNewUser };
}

/**
 * public.users is kept in lockstep with auth.users by the signup trigger and
 * is indexed on email, which makes it a cheaper lookup than paging the admin
 * user list.
 */
async function findAuthUserIdByEmail(email: string): Promise<string | null> {
  const admin = createAdminSupabase();
  const { data } = await admin
    .from("users")
    .select("id")
    .eq("email", email)
    .maybeSingle<{ id: string }>();
  return data?.id ?? null;
}

function isAlreadyRegistered(message: string): boolean {
  return /already (been )?registered|already exists/i.test(message);
}
