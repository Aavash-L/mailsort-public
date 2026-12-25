import { NextResponse, type NextRequest } from "next/server";
import { authorizeMailbox, failure } from "@/lib/api";
import { disconnectMailboxCompletely } from "@/lib/orgs/delete-data";

/** Disconnects one mailbox and destroys its tokens. Mail is never touched. */
export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  try {
    const result = await disconnectMailboxCompletely({
      mailboxId,
      actorUserId: auth.user.id,
      request,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return failure(error, "Could not disconnect that mailbox");
  }
}
