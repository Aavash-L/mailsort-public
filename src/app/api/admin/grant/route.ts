import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { isAdminAddress } from "@/lib/email/send";
import { isVerified } from "@/lib/signup/gate";
import { rejectCrossSiteWrite, failure } from "@/lib/api";
import { GRANTABLE, grantPlan } from "@/lib/billing/grant";

const bodySchema = z.object({
  email: z.string().trim().email(),
  plan: z.enum(["free", "pro", "creator", "team"]),
  seats: z.number().int().min(1).max(100).optional(),
});

export async function POST(request: NextRequest) {
  const denied = rejectCrossSiteWrite(request);
  if (denied) return denied;

  const user = await getSessionUser();
  // Same answer whether they are signed out or simply not an operator: the
  // endpoint should not confirm it exists to anyone who isn't one.
  // The verified check is not redundant with the address check: an operator
  // address that nobody has registered yet could be claimed by whoever signs
  // up with it first, and a session exists before the code is entered.
  if (!user || !isAdminAddress(user.email) || !(await isVerified(user.id))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: `Give an email address and one of: ${GRANTABLE.join(", ")}.` },
      { status: 400 },
    );
  }

  try {
    const result = await grantPlan({ ...parsed.data, actorUserId: user.id });
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not change that plan");
  }
}
