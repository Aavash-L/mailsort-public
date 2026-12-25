import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyFromPoller } from "@/lib/imap/service";
import { queueImapChanges } from "@/lib/imap/inbound";

/**
 * services/imap-poller reports new or newly-read inbox mail here, in place
 * of the webhook Gmail and Outlook send. Signed by the poller; queued for
 * the same sorter, never classified inline.
 */

const schema = z.object({
  mailboxId: z.string().uuid(),
  messageIds: z.array(z.string().min(1).max(1000)).min(1).max(1000),
});

export async function POST(request: Request) {
  const verified = await verifyFromPoller(request);
  if (!verified.ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = schema.safeParse(safeJson(verified.body));
  if (!parsed.success) return NextResponse.json({ error: "bad request" }, { status: 400 });

  const result = await queueImapChanges(parsed.data.mailboxId, parsed.data.messageIds);
  return NextResponse.json({ ok: true, ...result });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
