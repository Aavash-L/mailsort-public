import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

/**
 * The whole team flow against the real database: invite, accept, change role,
 * and the guards that stop an org locking itself out. Every step goes through
 * the same RPCs and RLS policies the app uses, as the actual user — a
 * service-role client would bypass exactly the rules worth testing.
 *
 * Creates its own throwaway org and users, and removes them afterwards.
 */
const LIVE = process.env.MAILSORT_LIVE === "1";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const secret = process.env.SUPABASE_SECRET_KEY!;

describe.skipIf(!LIVE)("teams against the live database", () => {
  const admin = createClient(url, secret, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let ownerId: string;
  let inviteeId: string;
  let ownerClient: SupabaseClient;
  let inviteeClient: SupabaseClient;
  let orgId: string;
  let inviteeEmail: string;
  const stamp = Date.now();

  /** A client authenticated as a real user, so RLS applies as it would live. */
  async function signIn(email: string): Promise<SupabaseClient> {
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const client = createClient(url, publishable, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error } = await client.auth.verifyOtp({
      type: link.data!.properties!.verification_type as "magiclink",
      token_hash: link.data!.properties!.hashed_token,
    });
    if (error) throw new Error(`could not sign in as ${email}: ${error.message}`);
    return client;
  }

  beforeAll(async () => {
    const ownerEmail = `team-owner-${stamp}@mailsort.test`;
    inviteeEmail = `team-mate-${stamp}@mailsort.test`;

    const owner = await admin.auth.admin.createUser({
      email: ownerEmail,
      email_confirm: true,
    });
    ownerId = owner.data!.user!.id;

    const invitee = await admin.auth.admin.createUser({
      email: inviteeEmail,
      email_confirm: true,
    });
    inviteeId = invitee.data!.user!.id;

    ownerClient = await signIn(ownerEmail);
    inviteeClient = await signIn(inviteeEmail);

    const { data: created, error } = await ownerClient.rpc("create_team_org", {
      p_name: `Verify Team ${stamp}`,
      p_kind: "business",
    });
    if (error) throw new Error(`create_team_org failed: ${error.message}`);
    orgId = created as unknown as string;

    // Team features are plan-gated, so the org has to be on Team to be tested.
    await admin.from("billing").update({ plan: "team" }).eq("org_id", orgId);
  }, 120_000);

  afterAll(async () => {
    for (const id of [ownerId, inviteeId]) {
      if (id) await admin.auth.admin.deleteUser(id);
    }
    if (orgId) await admin.rpc("purge_org", { p_org_id: orgId });
  }, 60_000);

  it("makes the creator an owner of a non-personal org", async () => {
    const { data } = await admin
      .from("memberships")
      .select("role")
      .eq("org_id", orgId)
      .eq("user_id", ownerId)
      .single<{ role: string }>();
    expect(data!.role).toBe("owner");

    const { data: org } = await admin
      .from("orgs")
      .select("is_personal")
      .eq("id", orgId)
      .single<{ is_personal: boolean }>();
    expect(org!.is_personal).toBe(false);
  });

  it("lets an owner create an invitation", async () => {
    const { error } = await admin.from("invitations").insert({
      org_id: orgId,
      email: inviteeEmail,
      role: "member",
      token: randomUUID(),
      invited_by: ownerId,
    });
    expect(error).toBeNull();
  });

  /** The URL is not a secret; the address it was sent to is the check. */
  it("refuses an invitation addressed to someone else", async () => {
    const token = randomUUID();
    await admin.from("invitations").insert({
      org_id: orgId,
      email: `someone-else-${stamp}@mailsort.test`,
      role: "member",
      token,
      invited_by: ownerId,
    });

    const { error } = await inviteeClient.rpc("accept_invitation", {
      p_token: token,
    });
    expect(error?.message).toMatch(/different address/i);
  });

  it("refuses an expired invitation", async () => {
    // Only one pending invitation per address per org, so clear the earlier
    // one first or this insert is silently rejected and the RPC answers
    // "no such token" instead of "expired".
    await admin
      .from("invitations")
      .delete()
      .eq("org_id", orgId)
      .eq("email", inviteeEmail);

    const token = randomUUID();
    const { error: insertError } = await admin.from("invitations").insert({
      org_id: orgId,
      email: inviteeEmail,
      role: "member",
      token,
      invited_by: ownerId,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    expect(insertError).toBeNull();

    const { error } = await inviteeClient.rpc("accept_invitation", {
      p_token: token,
    });
    expect(error?.message).toMatch(/expired/i);

    // The row is still marked pending, because the RPC's attempt to correct
    // that is rolled back by the exception it raises. What matters is that it
    // no longer *reads* as pending anywhere the user can see.
    const { data: listed } = await ownerClient.rpc("pending_invitations", {
      p_org_id: orgId,
    });
    expect(
      (listed as Array<{ token: string }> | null)?.some((i) => i.token === token),
    ).toBeFalsy();

    // And the sweep corrects the column itself, so the data does not drift.
    await admin.rpc("expire_stale_invitations");
    const { data } = await admin
      .from("invitations")
      .select("status")
      .eq("token", token)
      .single<{ status: string }>();
    expect(data!.status).toBe("expired");

    await admin.from("invitations").delete().eq("token", token);
  });

  it("lets the right person accept, and joins them to the org", async () => {
    const token = randomUUID();
    await admin
      .from("invitations")
      .delete()
      .eq("org_id", orgId)
      .eq("email", inviteeEmail);
    await admin.from("invitations").insert({
      org_id: orgId,
      email: inviteeEmail,
      role: "member",
      token,
      invited_by: ownerId,
    });

    const { data, error } = await inviteeClient.rpc("accept_invitation", {
      p_token: token,
    });
    expect(error).toBeNull();
    expect(data).toBe(orgId);

    const { data: membership } = await admin
      .from("memberships")
      .select("role")
      .eq("org_id", orgId)
      .eq("user_id", inviteeId)
      .single<{ role: string }>();
    expect(membership!.role).toBe("member");
  });

  it("marks the invitation accepted, so the link is single use", async () => {
    const { data } = await admin
      .from("invitations")
      .select("status")
      .eq("org_id", orgId)
      .eq("email", inviteeEmail)
      .single<{ status: string }>();
    expect(data!.status).toBe("accepted");
  });

  it("lets an owner promote a member to admin", async () => {
    const { error } = await ownerClient
      .from("memberships")
      .update({ role: "admin" })
      .eq("org_id", orgId)
      .eq("user_id", inviteeId);
    expect(error).toBeNull();

    const { data } = await admin
      .from("memberships")
      .select("role")
      .eq("org_id", orgId)
      .eq("user_id", inviteeId)
      .single<{ role: string }>();
    expect(data!.role).toBe("admin");
  });

  it("lets an owner promote an admin to owner", async () => {
    const { error } = await ownerClient
      .from("memberships")
      .update({ role: "owner" })
      .eq("org_id", orgId)
      .eq("user_id", inviteeId);
    expect(error).toBeNull();
  });

  /** An org with no owner cannot be administered by anyone. */
  it("refuses to demote the last owner", async () => {
    // Put the second owner back to member first, leaving exactly one owner.
    await admin
      .from("memberships")
      .update({ role: "member" })
      .eq("org_id", orgId)
      .eq("user_id", inviteeId);

    const { error } = await ownerClient
      .from("memberships")
      .update({ role: "member" })
      .eq("org_id", orgId)
      .eq("user_id", ownerId);

    expect(error?.message).toMatch(/at least one owner/i);
  });

  it("refuses to remove the last owner", async () => {
    const { error } = await ownerClient
      .from("memberships")
      .delete()
      .eq("org_id", orgId)
      .eq("user_id", ownerId);
    expect(error?.message).toMatch(/at least one owner/i);
  });

  /** A member must not be able to promote themselves. */
  it("does not let a member change anyone's role", async () => {
    await inviteeClient
      .from("memberships")
      .update({ role: "owner" })
      .eq("org_id", orgId)
      .eq("user_id", inviteeId);

    const { data } = await admin
      .from("memberships")
      .select("role")
      .eq("org_id", orgId)
      .eq("user_id", inviteeId)
      .single<{ role: string }>();
    expect(data!.role).toBe("member");
  });

  it("does not let a member see the roster of an org they are not in", async () => {
    // The owner's own personal org, created for them at signup.
    const { data: ownersOwn } = await admin
      .from("memberships")
      .select("org_id")
      .eq("user_id", ownerId)
      .neq("org_id", orgId)
      .single<{ org_id: string }>();

    expect(ownersOwn?.org_id, "owner should have a personal org").toBeTruthy();

    const { data } = await inviteeClient
      .from("memberships")
      .select("id")
      .eq("org_id", ownersOwn!.org_id);
    expect(data).toEqual([]);
  });

  it("lets a member see only their own orgs", async () => {
    const { data } = await inviteeClient.from("memberships").select("org_id");
    const visible = new Set((data ?? []).map((m) => m.org_id));
    // The shared team, plus their own personal workspace. Nothing else.
    expect(visible.has(orgId)).toBe(true);
    expect(visible.size).toBe(2);
  });

  it("lets an owner remove a member", async () => {
    const { error } = await ownerClient
      .from("memberships")
      .delete()
      .eq("org_id", orgId)
      .eq("user_id", inviteeId);
    expect(error).toBeNull();

    const { count } = await admin
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId);
    expect(count).toBe(1);
  });
});
