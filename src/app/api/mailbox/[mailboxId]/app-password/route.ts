import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeMailbox } from "@/lib/api";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { ImapConnectError, updateImapPassword } from "@/lib/imap/connect";
import { tooManyImapAttempts } from "@/lib/imap/limits";
import { ProviderError } from "@/lib/providers/errors";
import type { Mailbox } from "@/lib/db/types";

/** "Update app password": replaces the stored one once the new one works. */

const schema = z.object({
  password: z.string().transform((p) => p.replace(/\s+/g, "")).pipe(z.string().min(1).max(256)),
});

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ mailboxId: string }> },
) {
  const { mailboxId } = await ctx.params;
  const auth = await authorizeMailbox(mailboxId, request);
  if (auth instanceof NextResponse) return auth;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Paste the new app password.", code: "invalid" }, { status: 400 });
  }

  if (await tooManyImapAttempts(request, auth.user.id)) {
    return NextResponse.json(
      { error: "That's a lot of attempts. Wait an hour before trying again, so Yahoo doesn't lock your account.", code: "rate_limited" },
      { status: 429 },
    );
  }

  const { data: mailbox } = await createAdminSupabase()
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox || mailbox.provider !== "imap") {
    return NextResponse.json({ error: "That mailbox doesn't use an app password." }, { status: 400 });
  }

  try {
    await updateImapPassword({ mailbox, userId: auth.user.id, password: parsed.data.password, request });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ImapConnectError) {
      return NextResponse.json({ error: error.message, code: error.reason }, { status: 422 });
    }
    if (error instanceof ProviderError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 503 });
    }
    console.error("[imap app password]", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ error: "Something went wrong. Try again in a minute." }, { status: 500 });
  }
}
