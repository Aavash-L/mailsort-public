import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSessionUser, listOrgs } from "@/lib/auth/session";
import { createTeam } from "@/lib/orgs/team";
import { failure } from "@/lib/api";

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  const orgs = await listOrgs();
  return NextResponse.json({
    orgs: orgs.map((o) => ({ ...o.org, role: o.role })),
  });
}

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["personal", "creator", "accountant", "business"]).optional(),
});

export async function POST(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "A team needs a name." }, { status: 400 });
  }

  try {
    const result = await createTeam(parsed.data);
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not create that team");
  }
}
