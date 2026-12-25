import { NextResponse } from "next/server";
import { z } from "zod";
import { rejectCrossSiteWrite } from "@/lib/api";
import { getOrgContext, getSessionUser } from "@/lib/auth/session";
import { isVerified } from "@/lib/signup/gate";
import { ImapConnectError, connectImapMailbox } from "@/lib/imap/connect";
import { tooManyImapAttempts } from "@/lib/imap/limits";
import { PlanLimitError } from "@/lib/mailboxes/connect";
import { ProviderError } from "@/lib/providers/errors";

/**
 * Connects a Yahoo (or other IMAP preset) mailbox with an app password.
 * The password is checked against the real server before anything is kept,
 * and the answer never contains it.
 */

const schema = z.object({
  preset: z.string().min(1).max(40),
  email: z.string().trim().email().max(320),
  // App passwords are pasted; tolerate the spaces some providers display.
  password: z.string().transform((p) => p.replace(/\s+/g, "")).pipe(z.string().min(1).max(256)),
  orgId: z.string().uuid().optional(),
});

export async function POST(request: Request) {
  const denied = rejectCrossSiteWrite(request);
  if (denied) return denied;

  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!(await isVerified(user.id))) {
    return NextResponse.json({ error: "Confirm your email before connecting a mailbox.", code: "unverified" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter your email address and the app password.", code: "invalid" }, { status: 400 });
  }

  if (await tooManyImapAttempts(request, user.id)) {
    return NextResponse.json(
      { error: "That's a lot of attempts. Wait an hour before trying again, so Yahoo doesn't lock your account.", code: "rate_limited" },
      { status: 429 },
    );
  }

  const org = await getOrgContext(parsed.data.orgId);
  if (!org) return NextResponse.json({ error: "No workspace found for this account" }, { status: 404 });

  try {
    const { mailbox, isNew } = await connectImapMailbox({
      orgId: org.org.id,
      userId: user.id,
      presetId: parsed.data.preset,
      email: parsed.data.email,
      password: parsed.data.password,
      request,
    });
    const next =
      isNew || mailbox.onboarding_state === "pending"
        ? `/app/onboarding/${mailbox.id}`
        : `/app/mailbox/${mailbox.id}`;
    return NextResponse.json({ ok: true, mailboxId: mailbox.id, next });
  } catch (error) {
    return answer(error);
  }
}

function answer(error: unknown) {
  if (error instanceof ImapConnectError) {
    return NextResponse.json({ error: error.message, code: error.reason }, { status: 422 });
  }
  if (error instanceof PlanLimitError) {
    return NextResponse.json({ error: error.message, code: "plan_limit" }, { status: 402 });
  }
  if (error instanceof ProviderError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 503 });
  }
  // Deliberately not the error's text: nothing that touched the password
  // is echoed or logged.
  console.error("[imap connect]", error instanceof Error ? error.name : "unknown");
  return NextResponse.json({ error: "Something went wrong connecting that mailbox. Try again in a minute." }, { status: 500 });
}
