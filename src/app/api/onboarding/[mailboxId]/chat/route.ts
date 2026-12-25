import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure, hateBlocked } from "@/lib/api";
import { HateBlockedError, sendChatMessage } from "@/lib/onboarding/session";
import { containsHate } from "@/lib/moderation/hate";
import {
  budgetRefusal,
  consumeAiRequest,
  refundAiRequest,
} from "@/lib/billing/ai-budget";
import { createAdminSupabase } from "@/lib/supabase/admin";


const bodySchema = z.object({
  message: z.string().trim().min(1).max(2000),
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
    return NextResponse.json({ error: "Say a bit more than that." }, { status: 400 });
  }

  try {
    const orgId = await orgOf(mailboxId);
    const blocked = () =>
      hateBlocked({ orgId, userId: auth.user.id, mailboxId, surface: "onboarding", request });
    // Refused before anything is spent, sent to the model, or saved.
    if (containsHate(parsed.data.message)) return blocked();

    const budget = await consumeAiRequest({ orgId, userId: auth.user.id });
    if (!budget.allowed) return budgetRefusal(budget);

    try {
      return NextResponse.json({
        ...(await sendChatMessage({ mailboxId, message: parsed.data.message })),
        aiQuota: budget.quota,
      });
    } catch (error) {
      await refundAiRequest(orgId);
      if (error instanceof HateBlockedError) return blocked();
      throw error;
    }
  } catch (error) {
    return failure(error, "Could not apply that change");
  }
}

/** The org that pays for this mailbox's model calls. */
async function orgOf(mailboxId: string): Promise<string> {
  const { data } = await createAdminSupabase()
    .from("mailboxes")
    .select("org_id")
    .eq("id", mailboxId)
    .maybeSingle<{ org_id: string }>();
  if (!data) throw new Error("That mailbox no longer exists");
  return data.org_id;
}


export const maxDuration = 120;
