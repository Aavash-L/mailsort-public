import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox, failure } from "@/lib/api";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import type { Mailbox } from "@/lib/db/types";

const bodySchema = z.object({ keepInInbox: z.boolean() });

/**
 * Whether sorted mail also leaves the inbox.
 *
 * Only Gmail can do both at once, because a label is a tag rather than a
 * place. In Outlook a folder *is* where the message lives, so filing it and
 * taking it out of the inbox are the same act — the switch is refused there
 * rather than stored and quietly ignored.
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
    const { data: mailbox } = await db
      .from("mailboxes")
      .select("*")
      .eq("id", mailboxId)
      .maybeSingle<Mailbox>();
    if (!mailbox) return NextResponse.json({ error: "not_found" }, { status: 404 });

    if (mailbox.provider !== "gmail" && parsed.data.keepInInbox) {
      return NextResponse.json(
        {
          error:
            "Outlook moves a message into a folder rather than tagging it, so " +
            "it cannot be in a folder and the inbox at the same time.",
        },
        { status: 400 },
      );
    }

    const { data: updated, error } = await db
      .from("mailboxes")
      .update({ keep_in_inbox: parsed.data.keepInInbox })
      .eq("id", mailboxId)
      .select("*")
      .maybeSingle<Mailbox>();
    if (error) throw new Error(error.message);

    await recordAudit({
      orgId: mailbox.org_id,
      actorUserId: auth.user.id,
      action: parsed.data.keepInInbox
        ? "mailbox.keep_in_inbox_on"
        : "mailbox.keep_in_inbox_off",
      targetType: "mailbox",
      targetId: mailbox.id,
      request,
    });

    return NextResponse.json({ keepInInbox: updated!.keep_in_inbox });
  } catch (error) {
    return failure(error, "Could not change that");
  }
}
