import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure } from "@/lib/api";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { inngest, mailboxChanged } from "@/inngest/client";
import type { Mailbox } from "@/lib/db/types";

const bodySchema = z.object({ enabled: z.boolean() });

/**
 * Pause and resume sorting. Pausing stops new mail being filed; it does not
 * move anything back, because undoing weeks of filing is a different decision
 * and the user should make it deliberately.
 */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "on or off?" }, { status: 400 });
  }

  try {
    const db = createAdminSupabase();
    const { data: mailbox, error } = await db
      .from("mailboxes")
      .update({ sort_enabled: parsed.data.enabled })
      .eq("id", mailboxId)
      // A mailbox needing reconnection cannot be resumed into working order.
      .neq("status", "needs_reauth")
      .select("*")
      .maybeSingle<Mailbox>();

    if (error) throw new Error(error.message);
    if (!mailbox) {
      return NextResponse.json(
        { error: "Reconnect this mailbox before resuming sorting." },
        { status: 400 },
      );
    }

    await recordAudit({
      orgId: mailbox.org_id,
      actorUserId: auth.user.id,
      action: parsed.data.enabled ? "mailbox.sorting_resumed" : "mailbox.sorting_paused",
      targetType: "mailbox",
      targetId: mailbox.id,
      request,
    });

    // Resuming should catch up on whatever arrived while it was off, rather
    // than waiting for the next sweep.
    if (parsed.data.enabled) {
      try {
        await inngest.send(
          mailboxChanged.create({ mailboxId: mailbox.id, reason: "manual" }),
        );
      } catch {
        // The sweep will get it; not worth failing the toggle over.
      }
    }

    return NextResponse.json({ sortEnabled: mailbox.sort_enabled });
  } catch (error) {
    return failure(error, "Could not change that");
  }
}
