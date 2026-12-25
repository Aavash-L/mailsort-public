import { NextResponse, type NextRequest } from "next/server";
import { authorizeMailbox, failure } from "@/lib/api";
import { runScanAndDraft } from "@/lib/onboarding/session";
import {
  budgetRefusal,
  consumeAiRequest,
  refundAiRequest,
} from "@/lib/billing/ai-budget";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { z } from "zod";

/**
 * "adopt" keeps the folders the person already has; "propose" asks for a new
 * structure. Left out, a mailbox with a real folder tree is adopted and an
 * empty one gets a proposal.
 */
const body = z.object({ mode: z.enum(["adopt", "propose"]).optional() });


/** Scans the last 14 days (metadata only) and drafts a plan. Moves nothing. */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  try {
    const orgId = await orgOf(mailboxId);
    const budget = await consumeAiRequest({ orgId, userId: auth.user.id });
    if (!budget.allowed) return budgetRefusal(budget);

    const parsed = body.safeParse(await request.json().catch(() => ({})));
    const mode = parsed.success ? parsed.data.mode : undefined;

    try {
      return NextResponse.json({
        ...(await runScanAndDraft(mailboxId, { mode })),
        aiQuota: budget.quota,
      });
    } catch (error) {
      await refundAiRequest(orgId);
      throw error;
    }
  } catch (error) {
    return failure(error, "The scan could not be completed");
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


// A scan of 500 messages plus a Sonnet turn takes longer than the default.
export const maxDuration = 300;
