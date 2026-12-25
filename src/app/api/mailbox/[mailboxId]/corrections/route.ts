import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure } from "@/lib/api";
import {
  dismissCorrection,
  pendingPrompts,
  promoteCorrectionToRule,
} from "@/lib/learning/corrections";

/** Corrections awaiting an "always do this?" answer. */
export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  return NextResponse.json({ corrections: await pendingPrompts(mailboxId) });
}

const bodySchema = z.object({
  correctionId: z.string().uuid(),
  action: z.enum(["always", "dismiss"]),
});

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }

  try {
    if (parsed.data.action === "dismiss") {
      await dismissCorrection(parsed.data.correctionId);
      return NextResponse.json({ dismissed: true });
    }

    const result = await promoteCorrectionToRule({
      correctionId: parsed.data.correctionId,
      actorUserId: auth.user.id,
      request,
    });
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not save that");
  }
}
