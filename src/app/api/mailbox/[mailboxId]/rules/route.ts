import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure, hateBlocked } from "@/lib/api";
import { anyHate, containsHate, proposalTexts } from "@/lib/moderation/hate";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  applyRuleChange,
  editorRuleSchema,
  mailLookupOf,
  proposeRuleChange,
} from "@/lib/rules/editor";
import { answerMailQuestion, localDate, safeTimeZone } from "@/lib/rules/mail-question";
import { limitsForOrg } from "@/lib/billing/limits";
import { backfillWindowDays } from "@/lib/billing/plans";
import {
  budgetRefusal,
  consumeAiRequest,
  refundAiRequest,
} from "@/lib/billing/ai-budget";
import type { Mailbox } from "@/lib/db/types";

const proposeSchema = z.object({
  instruction: z.string().trim().min(1).max(1000),
  /** Earlier turns, so follow-ups make sense. Capped and re-shaped server-side. */
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(4000),
      }),
    )
    .max(40)
    .default([]),
  /** The browser's zone, so "today" means the person's today. */
  timeZone: z.string().max(64).optional(),
});

/**
 * The proposal comes back from the browser, so it is re-validated here rather
 * than trusted. Shape only — every operation is checked again against the
 * mailbox and the plan when it is applied.
 */
const applySchema = z.object({
  proposal: z.object({
    reply: z.string(),
    create: z.array(editorRuleSchema).max(20),
    delete_rule_names: z.array(z.string()),
    folder_operations: z
      .array(
        z.object({
          op: z.enum(["create", "rename", "remove"]),
          path: z.string().max(300),
          new_path: z.string().max(300).default(""),
          move_messages_to: z.string().max(300).default(""),
          reason: z.string().default(""),
        }),
      )
      .max(20)
      .default([]),
  }),
});

/**
 * Preview a plain-English rule change, or answer a question about the mail
 * itself. Nothing is saved here either way.
 */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = proposeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Say a bit more than that." }, { status: 400 });
  }

  try {
    const mailbox = await loadMailbox(mailboxId);
    const blocked = () =>
      hateBlocked({
        orgId: mailbox.org_id,
        userId: auth.user.id,
        mailboxId,
        surface: "assistant",
        request,
      });

    // Refused before anything is spent or sent to the model.
    if (containsHate(parsed.data.instruction)) return blocked();
    // A turn that was refused earlier is not carried into the conversation.
    const history = parsed.data.history.filter((turn) => !containsHate(turn.content));

    // Charged before the call, because the tokens are spent either way.
    const budget = await consumeAiRequest({
      orgId: mailbox.org_id,
      userId: auth.user.id,
    });
    if (!budget.allowed) return budgetRefusal(budget);

    try {
      const limits = await limitsForOrg(mailbox.org_id);
      const timeZone = safeTimeZone(parsed.data.timeZone);
      const windowDays = backfillWindowDays(limits.plan);
      const proposal = await proposeRuleChange({
        mailbox,
        instruction: parsed.data.instruction,
        history,
        maxFolders: limits.maxFolders,
        today: { date: localDate(new Date(), timeZone), timeZone },
        windowDays,
      });
      // The model is told not to, but its answer is checked regardless.
      if (anyHate(proposalTexts(proposal))) {
        await refundAiRequest(mailbox.org_id);
        return blocked();
      }

      // A question about the mail itself: read it and answer. Still one
      // request from the allowance, and still nothing is proposed or saved.
      const lookup = mailLookupOf(proposal);
      if (lookup) {
        const answer = await answerMailQuestion({
          mailbox,
          question: parsed.data.instruction,
          history,
          ...lookup,
          timeZone,
          windowDays,
        });
        // Only the model's own words: a subject line in their mail is theirs.
        if (containsHate(answer.text)) {
          await refundAiRequest(mailbox.org_id);
          return blocked();
        }
        return NextResponse.json({
          answer,
          // A tab opened before this shipped only reads `proposal`. An empty
          // one carries the answer as its reply, so that tab shows the text
          // instead of failing on a missing proposal.
          proposal: { reply: answer.text, create: [], delete_rule_names: [], folder_operations: [] },
          aiQuota: budget.quota,
        });
      }

      const { mail_lookup: _unused, ...change } = proposal;
      return NextResponse.json({ proposal: change, aiQuota: budget.quota });
    } catch (error) {
      // Nothing was produced, so nothing should have been charged.
      await refundAiRequest(mailbox.org_id);
      throw error;
    }
  } catch (error) {
    return failure(error, "Could not understand that instruction");
  }
}

/** Apply a proposal the user has seen and approved. */
export async function PUT(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = applySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "nothing to apply" }, { status: 400 });
  }

  try {
    const mailbox = await loadMailbox(mailboxId);
    // The proposal comes back from the browser, so it could have been edited
    // to name a folder or rule with a slur without the model ever seeing it.
    if (anyHate(proposalTexts(parsed.data.proposal))) {
      return hateBlocked({
        orgId: mailbox.org_id,
        userId: auth.user.id,
        mailboxId,
        surface: "assistant",
        request,
      });
    }
    const result = await applyRuleChange({
      mailbox,
      proposal: parsed.data.proposal,
      actorUserId: auth.user.id,
      request,
    });
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not save those rules");
  }
}

async function loadMailbox(mailboxId: string): Promise<Mailbox> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();
  if (!data) throw new Error("That mailbox no longer exists");
  return data;
}

export const maxDuration = 120;
