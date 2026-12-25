import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeOrg } from "@/lib/orgs/guard";
import { changeRole, listMembers, removeMember } from "@/lib/orgs/team";
import { failure } from "@/lib/api";

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await ctx.params;
  const auth = await authorizeOrg(orgId, "member", request);
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json({ members: await listMembers(orgId) });
}

const patchSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["owner", "admin", "member"]),
});

export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await ctx.params;
  const auth = await authorizeOrg(orgId, "admin", request);
  if (auth instanceof NextResponse) return auth;

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "unknown role" }, { status: 400 });
  }

  // Only an owner can mint another owner; an admin promoting itself would be
  // a privilege escalation.
  if (parsed.data.role === "owner" && auth.role !== "owner") {
    return NextResponse.json(
      { error: "Only an owner can make someone else an owner." },
      { status: 403 },
    );
  }

  try {
    const result = await changeRole({
      orgId,
      userId: parsed.data.userId,
      role: parsed.data.role,
      actorUserId: auth.user.id,
    });
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({ members: await listMembers(orgId) });
  } catch (error) {
    return failure(error, "Could not change that role");
  }
}

export async function DELETE(
  request: NextRequest,
  ctx: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await ctx.params;
  const auth = await authorizeOrg(orgId, "admin", request);
  if (auth instanceof NextResponse) return auth;

  const userId = new URL(request.url).searchParams.get("userId");
  if (!userId) {
    return NextResponse.json({ error: "which member?" }, { status: 400 });
  }

  try {
    const result = await removeMember({
      orgId,
      userId,
      actorUserId: auth.user.id,
    });
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({ members: await listMembers(orgId) });
  } catch (error) {
    return failure(error, "Could not remove that member");
  }
}
