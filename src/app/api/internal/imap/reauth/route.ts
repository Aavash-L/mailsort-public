import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyFromPoller } from "@/lib/imap/service";
import { markImapNeedsReauth } from "@/lib/imap/inbound";

/** The poller has had five logins refused in a row for this mailbox. */

const schema = z.object({
  mailboxId: z.string().uuid(),
  reason: z.string().max(64),
});

export async function POST(request: Request) {
  const verified = await verifyFromPoller(request);
  if (!verified.ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let payload: unknown = null;
  try {
    payload = JSON.parse(verified.body);
  } catch {
    // falls through to the schema check
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) return NextResponse.json({ error: "bad request" }, { status: 400 });

  await markImapNeedsReauth(parsed.data.mailboxId, parsed.data.reason);
  return NextResponse.json({ ok: true });
}
