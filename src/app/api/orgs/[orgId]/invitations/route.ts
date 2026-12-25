import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeOrg } from "@/lib/orgs/guard";
import { inviteMember, listPendingInvitations, revokeInvitation } from "@/lib/orgs/team";
import { failure } from "@/lib/api";

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await ctx.params;
  const auth = await authorizeOrg(orgId, "admin", request);
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json({ invitations: await listPendingInvitations(orgId) });
}

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(["admin", "member"]).default("member"),
});

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await ctx.params;
  const auth = await authorizeOrg(orgId, "admin", request);
  if (auth instanceof NextResponse) return auth;

  const parsed = inviteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "That is not an email address." }, { status: 400 });
  }

  try {
    const result = await inviteMember({
      orgId,
      email: parsed.data.email,
      role: parsed.data.role,
      invitedBy: auth.user.id,
      request,
    });
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not send that invitation");
  }
}

export async function DELETE(
  request: NextRequest,
  ctx: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await ctx.params;
  const auth = await authorizeOrg(orgId, "admin", request);
  if (auth instanceof NextResponse) return auth;

  const invitationId = new URL(request.url).searchParams.get("invitationId");
  if (!invitationId) {
    return NextResponse.json({ error: "which invitation?" }, { status: 400 });
  }

  try {
    await revokeInvitation({ invitationId, orgId, actorUserId: auth.user.id });
    return NextResponse.json({ invitations: await listPendingInvitations(orgId) });
  } catch (error) {
    return failure(error, "Could not revoke that invitation");
  }
}
