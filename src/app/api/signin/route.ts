import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/rate-limit";
import { logSecurityEvent } from "@/lib/security-log";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(200),
});

/**
 * Wrong passwords an address may collect, from anywhere, before it is locked.
 *
 * The per-IP limit below stops one client guessing; this stops many clients
 * guessing the same account. It is the one that can be turned against a
 * user — anyone can lock an address by typing it wrong often enough — so the
 * lock is short and only failures count toward it.
 */
const LOCKOUT_FAILURES = 10;
const LOCKOUT_WINDOW_SECONDS = 15 * 60;

const LOCKED_MESSAGE =
  "Too many wrong attempts on this account. Try again in 15 minutes, or reset your password.";

/**
 * Signing in with a password.
 *
 * The counterpart to /api/signup, which without this left anyone who chose a
 * password unable to get back in once their session lapsed.
 */
export async function POST(request: NextRequest) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter your email and password." }, { status: 400 });
  }
  const { email, password } = parsed.data;
  const ip = clientIp(request);
  const db = createAdminSupabase();
  const lockKey = `signin-fail:${email}`;

  // Checked before the attempt, so a locked account is not being tested at
  // all. Keyed on what was typed, not on an account, so the answer is the
  // same whether or not the address is registered.
  const { data: failures } = await db.rpc("rate_limit_used", {
    p_key: lockKey,
    p_window_seconds: LOCKOUT_WINDOW_SECONDS,
  });
  if ((failures ?? 0) >= LOCKOUT_FAILURES) {
    await logSecurityEvent({ event: "signin.locked", request, email });
    return NextResponse.json({ error: LOCKED_MESSAGE }, { status: 429 });
  }

  // Guessing passwords is the one thing worth slowing down here, and it is
  // keyed on the address so one attacker cannot lock out an unrelated user.
  const { data: burst } = await db.rpc("consume_rate_limit", {
    p_key: `signin:${email}:${ip ?? "unknown"}`,
    p_window_seconds: 900,
    p_limit: 10,
  });
  if (burst?.[0] && !burst[0].allowed) {
    await logSecurityEvent({
      event: "rate_limit.exceeded",
      request,
      email,
      metadata: { limit: "signin" },
    });
    return NextResponse.json(
      { error: "Too many attempts. Try again in a few minutes." },
      { status: 429 },
    );
  }

  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error || !data.user) {
    await db.rpc("consume_rate_limit", {
      p_key: lockKey,
      p_window_seconds: LOCKOUT_WINDOW_SECONDS,
      p_limit: LOCKOUT_FAILURES,
    });
    await logSecurityEvent({ event: "signin.failure", request, email });
    // One message for both cases, so this cannot be used to discover which
    // addresses have accounts.
    return NextResponse.json(
      { error: "That email and password don't match." },
      { status: 400 },
    );
  }

  await logSecurityEvent({
    event: "signin.success",
    request,
    userId: data.user.id,
    email,
  });

  const { data: row } = await db
    .from("users")
    .select("verified_at")
    .eq("id", data.user.id)
    .maybeSingle<{ verified_at: string | null }>();

  return NextResponse.json({ ok: true, verified: !!row?.verified_at });
}
