import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeOrg } from "@/lib/orgs/guard";
import { failure } from "@/lib/api";
import { createPortalSession, isBillingConfigured } from "@/lib/billing/stripe";

const bodySchema = z.object({ orgId: z.string().uuid() });

export async function POST(request: NextRequest) {
  if (!isBillingConfigured()) {
    return NextResponse.json({ error: "billing not configured" }, { status: 503 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "which workspace?" }, { status: 400 });
  }

  const auth = await authorizeOrg(parsed.data.orgId, "owner", request);
  if (auth instanceof NextResponse) return auth;

  try {
    const result = await createPortalSession(parsed.data.orgId);
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not open the billing portal");
  }
}
