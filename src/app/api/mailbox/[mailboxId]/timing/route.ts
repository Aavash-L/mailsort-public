import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure } from "@/lib/api";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import type { Mailbox } from "@/lib/db/types";

const bodySchema = z.object({ sortAfterRead: z.boolean() });

/**
 * When a message is filed: as soon as it arrives, or only once it has been
 * read. Both providers report a read as a change, so the second mode needs no
 * extra machinery — the sorter simply leaves unread mail undecided.
 *
 * Changing this never moves anything by itself. Unread mail already waiting
 * is filed the next time it is opened.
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
    const { data: updated, error } = await db
      .from("mailboxes")
      .update({ sort_after_read: parsed.data.sortAfterRead })
      .eq("id", mailboxId)
      .select("*")
      .maybeSingle<Mailbox>();
    if (error) throw new Error(error.message);
    if (!updated) return NextResponse.json({ error: "not_found" }, { status: 404 });

    await recordAudit({
      orgId: updated.org_id,
      actorUserId: auth.user.id,
      action: parsed.data.sortAfterRead
        ? "mailbox.sort_after_read_on"
        : "mailbox.sort_after_read_off",
      targetType: "mailbox",
      targetId: updated.id,
      request,
    });

    return NextResponse.json({ sortAfterRead: updated.sort_after_read });
  } catch (error) {
    return failure(error, "Could not change that");
  }
}
