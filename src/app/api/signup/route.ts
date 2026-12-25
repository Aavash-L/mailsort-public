import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { isDisposableEmail } from "@/lib/signup/disposable";
import { verifyTurnstile } from "@/lib/signup/turnstile";
import { issueCode, SIGNUPS_PER_HOUR } from "@/lib/signup/codes";
import { clientIp } from "@/lib/rate-limit";
import { logSecurityEvent } from "@/lib/security-log";
import { sendEmail } from "@/lib/email/send";
import { publicEnv } from "@/lib/env";
import { BRAND } from "@/lib/brand";

const CHECK_EMAIL =
  "Check your inbox. If you already have an account with that address, we've sent you a link to sign in instead.";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  // Long rather than complicated: length is what actually helps.
  password: z.string().min(10).max(200),
  fullName: z.string().trim().max(120).optional(),
  turnstileToken: z.string().max(4000).optional(),
});

/**
 * Email-and-password signup.
 *
 * Every account created here can eventually attach a mailbox, and on Google
 * that spends one of a hundred slots we can never get back. So the address is
 * proven before anything can be connected, and the cheap filters — bot check,
 * throwaway domains, per-IP limits — run before an account exists at all.
 */
export async function POST(request: NextRequest) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Check the address and use at least 10 characters for the password." },
      { status: 400 },
    );
  }
  const { email, password, fullName } = parsed.data;

  const ip = clientIp(request);

  if (!(await verifyTurnstile(parsed.data.turnstileToken, ip))) {
    return NextResponse.json({ error: "That didn't look human. Try again." }, { status: 400 });
  }

  if (isDisposableEmail(email)) {
    return NextResponse.json(
      { error: "Please use an address you'll still have next week." },
      { status: 400 },
    );
  }

  const db = createAdminSupabase();

  if (ip) {
    const { data: burst } = await db.rpc("consume_rate_limit", {
      p_key: `signup-ip:${ip}`,
      p_window_seconds: 3600,
      p_limit: SIGNUPS_PER_HOUR,
    });
    if (burst?.[0] && !burst[0].allowed) {
      return NextResponse.json(
        { error: "Too many signups from here. Try again in an hour." },
        { status: 429 },
      );
    }
  }

  const { data: created, error } = await db.auth.admin.createUser({
    email,
    password,
    // Ours to confirm, via the code. Supabase's own mail is not in play.
    email_confirm: true,
    user_metadata: fullName ? { full_name: fullName } : undefined,
  });

  if (error || !created.user) {
    const already = /already|registered|exists/i.test(error?.message ?? "");
    if (already) {
      // Never say the address is taken: that turns this form into a way of
      // asking who has an account. The owner hears about it by email
      // instead, where only they can read it — at most once an hour, so the
      // form cannot be used to flood their inbox either.
      const { data: notice } = await db.rpc("consume_rate_limit", {
        p_key: `signup-existing:${email}`,
        p_window_seconds: 3600,
        p_limit: 1,
      });
      if (notice?.[0]?.allowed) {
        await sendEmail({
          to: email,
          subject: `You already have a ${BRAND.name} account`,
          text: [
            `Someone — probably you — tried to create a ${BRAND.name} account`,
            "with this address, but it already has one.",
            "",
            `Sign in: ${publicEnv.appUrl}/sign-in`,
            `Forgot your password? ${publicEnv.appUrl}/forgot-password`,
            "",
            "If this wasn't you, you can ignore this. Nothing has changed.",
          ].join("\n"),
        });
      }
      await logSecurityEvent({ event: "signup.existing_address", request, email });
      return NextResponse.json({ ok: true, checkEmail: true, message: CHECK_EMAIL });
    }
    return NextResponse.json(
      { error: "Could not create that account. Try again in a moment." },
      { status: 400 },
    );
  }

  await db
    .from("users")
    .update({ verified_at: null, signup_ip: ip })
    .eq("id", created.user.id);

  const issued = await issueCode({ userId: created.user.id, email });
  if (!issued.ok) {
    return NextResponse.json({ error: issued.reason }, { status: 429 });
  }

  // Sign them in so /verify knows who is entering the code. The session is
  // useless for connecting a mailbox until verified_at is set.
  const supabase = await createServerSupabase();
  await supabase.auth.signInWithPassword({ email, password });

  return NextResponse.json({ ok: true, pending: true });
}
