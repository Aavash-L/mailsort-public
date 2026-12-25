import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { checkCode, issueCode } from "@/lib/signup/codes";
import { overIpLimit } from "@/lib/rate-limit";
import { logSecurityEvent } from "@/lib/security-log";
import { revokeAllSessions } from "@/lib/auth/revoke-sessions";
import { sendEmail } from "@/lib/email/send";
import { BRAND } from "@/lib/brand";

/**
 * One answer for every way a reset can fail. "No code waiting", "too many
 * tries" and "expired" only ever happen to a real account, so passing them
 * through would let anyone test whether an address is registered: ask for a
 * code, submit a wrong one six times, and see which message comes back.
 */
const RESET_FAILED = "That code is wrong or has expired. Ask for a new one.";

const askSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
});

const resetSchema = askSchema.extend({
  code: z.string().trim().regex(/^\d{6}$/),
  password: z.string().min(10).max(200),
});

/** Looks up an account without saying whether one was found. */
async function findUserId(email: string): Promise<string | null> {
  const db = createAdminSupabase();
  for (let page = 1; page <= 10; page++) {
    const { data } = await db.auth.admin.listUsers({ page, perPage: 200 });
    const match = data?.users.find((u) => u.email?.toLowerCase() === email);
    if (match) return match.id;
    if (!data?.users.length || data.users.length < 200) break;
  }
  return null;
}

/**
 * Asking for a reset code.
 *
 * Always answers the same way. Whether an address has an account here is not
 * something a stranger should be able to establish by typing it into a form.
 */
export async function POST(request: NextRequest) {
  const parsed = askSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter your email address." }, { status: 400 });
  }

  // issueCode already caps codes per address. This caps one client walking a
  // list of addresses: every miss still costs a full scan of the user table,
  // and every hit sends mail from our domain.
  if (await overIpLimit({ request, name: "password-reset", perHour: 15 })) {
    await logSecurityEvent({
      event: "rate_limit.exceeded",
      request,
      email: parsed.data.email,
      metadata: { limit: "password-reset" },
    });
    return NextResponse.json(
      { error: "Too many requests. Try again in an hour." },
      { status: 429 },
    );
  }

  const userId = await findUserId(parsed.data.email);
  if (userId) {
    await issueCode({ userId, email: parsed.data.email, purpose: "reset" });
  }
  await logSecurityEvent({
    event: "password.reset_requested",
    request,
    userId,
    email: parsed.data.email,
  });

  return NextResponse.json({
    ok: true,
    message: "If that address has an account, a code is on its way.",
  });
}

/** Spending the code and setting the new password. */
export async function PUT(request: NextRequest) {
  const parsed = resetSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter the six-digit code and a password of at least 10 characters." },
      { status: 400 },
    );
  }
  const { email, code, password } = parsed.data;

  // Each address already stops after five wrong codes. This stops one client
  // spreading guesses across many addresses, a wrong code on each.
  if (await overIpLimit({ request, name: "password-reset-code", perHour: 20 })) {
    await logSecurityEvent({
      event: "rate_limit.exceeded",
      request,
      email,
      metadata: { limit: "password-reset-code" },
    });
    return NextResponse.json(
      { error: "Too many attempts. Try again in an hour." },
      { status: 429 },
    );
  }

  const userId = await findUserId(email);
  const result = userId
    ? await checkCode({ userId, code, purpose: "reset" })
    : { ok: false };

  if (!userId || !result.ok) {
    await logSecurityEvent({
      event: "password.reset_failed",
      request,
      userId,
      email,
    });
    return NextResponse.json({ error: RESET_FAILED }, { status: 400 });
  }

  const db = createAdminSupabase();
  const { error } = await db.auth.admin.updateUserById(userId, { password });
  if (error) {
    return NextResponse.json({ error: "Could not set that password." }, { status: 400 });
  }

  // Whoever knew the old password may still be signed in with it. A reset is
  // exactly when that matters, so every session ends here, and the person
  // resetting signs in fresh with the new one.
  const revoked = await revokeAllSessions(email, password);

  await logSecurityEvent({
    event: "password.changed",
    request,
    userId,
    email,
    metadata: { sessionsRevoked: revoked },
  });

  await sendEmail({
    to: email,
    subject: `Your ${BRAND.name} password was changed`,
    text: [
      `The password on your ${BRAND.name} account was just changed, and every`,
      "device that was signed in has been signed out.",
      "",
      "If this was you, there is nothing else to do.",
      "",
      "If it wasn't, reset your password again straight away and write to",
      `${BRAND.supportEmail} so we can look into it.`,
    ].join("\n"),
  });

  return NextResponse.json({ ok: true });
}
