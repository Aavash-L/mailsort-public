import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure } from "@/lib/api";
import { startOfToday, undoBatch, undoDecision, undoSince } from "@/lib/sorting/undo";

/**
 * "Today" is the wrong unit when something has gone wrong.
 *
 * A user watched a run misfile several hundred messages across an evening
 * and a morning, reverted "everything from today", and half of it stayed
 * where it was — because the bad run had started before midnight. The window
 * somebody needs is "since it started going wrong", which does not respect
 * the date.
 *
 * Bounded rather than open: reverting an arbitrary distance back would undo
 * filing people have long since accepted, and a week is past the point where
 * a mistake is still fresh.
 */
export const MAX_UNDO_HOURS = 168;

const bodySchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("decision"), decisionId: z.string().uuid() }),
  z.object({ scope: z.literal("batch"), batchId: z.string().uuid() }),
  z.object({ scope: z.literal("today") }),
  z.object({
    scope: z.literal("hours"),
    hours: z.number().int().positive().max(MAX_UNDO_HOURS),
  }),
]);

/** Undo one message, one batch, or everything filed today. */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "unknown undo scope" }, { status: 400 });
  }

  try {
    const common = { actorUserId: auth.user.id, request };

    const result =
      parsed.data.scope === "decision"
        ? await undoDecision({ decisionId: parsed.data.decisionId, ...common })
        : parsed.data.scope === "batch"
          ? await undoBatch({ mailboxId, batchId: parsed.data.batchId, ...common })
          : parsed.data.scope === "hours"
            ? await undoSince({
                mailboxId,
                since: new Date(Date.now() - parsed.data.hours * 3_600_000),
                ...common,
              })
            : await undoSince({ mailboxId, since: startOfToday(), ...common });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not undo that");
  }
}

export const maxDuration = 300;
