import { NextResponse, type NextRequest } from "next/server";
import { authorizeMailbox, failure } from "@/lib/api";
import { HateBlockedError, replacePlan } from "@/lib/onboarding/session";
import { BLOCKED_MESSAGE } from "@/lib/moderation/hate";

/** Direct edits from the preview, without going through the model. */
export async function PUT(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    return NextResponse.json(await replacePlan({ mailboxId, plan: body?.plan }));
  } catch (error) {
    if (error instanceof HateBlockedError) {
      return NextResponse.json({ error: BLOCKED_MESSAGE, code: "blocked" }, { status: 422 });
    }
    return failure(error, "Could not save that plan");
  }
}
