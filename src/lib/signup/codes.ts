import "server-only";

import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { BRAND } from "@/lib/brand";

/**
 * Six digits, by email, before an address may connect a mailbox.
 *
 * The code is stored hashed. Six digits is a small space, so the protection
 * is the attempt limit rather than the secret itself — but a leaked backup
 * should still not be a list of working codes.
 */

export const CODE_TTL_MINUTES = 15;
export const MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_SECONDS = 60;
/** Per address, per hour. Generous for a person, tedious for a script. */
export const CODES_PER_HOUR = 3;
/** Per IP, per hour. */
export const SIGNUPS_PER_HOUR = 5;

function hash(code: string): string {
  return createHash("sha256").update(`verify:${code}`).digest("hex");
}

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** A code is only ever spendable for the thing it was issued for. */
export type CodePurpose = "signup" | "reset";

export interface IssueResult {
  ok: boolean;
  reason?: string;
  retryAfterSeconds?: number;
}

/** Issues a code, or explains why not. Safe to call for an existing pending. */
export async function issueCode(params: {
  userId: string;
  email: string;
  purpose?: CodePurpose;
}): Promise<IssueResult> {
  const purpose: CodePurpose = params.purpose ?? "signup";
  const db = createAdminSupabase();

  const { data: existing } = await db
    .from("email_verifications")
    .select("last_sent_at")
    .eq("user_id", params.userId)
    .eq("purpose", purpose)
    .maybeSingle<{ last_sent_at: string }>();

  if (existing) {
    const since = (Date.now() - new Date(existing.last_sent_at).getTime()) / 1000;
    if (since < RESEND_COOLDOWN_SECONDS) {
      return {
        ok: false,
        reason: "Hang on a moment before asking for another code.",
        retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_SECONDS - since),
      };
    }
  }

  const { data: burst } = await db.rpc("consume_rate_limit", {
    p_key: `verify-code:${purpose}:${params.email.toLowerCase()}`,
    p_window_seconds: 3600,
    p_limit: CODES_PER_HOUR,
  });
  if (burst?.[0] && !burst[0].allowed) {
    return {
      ok: false,
      reason: "Too many codes requested for this address. Try again in an hour.",
    };
  }

  const code = newCode();
  const expires = new Date(Date.now() + CODE_TTL_MINUTES * 60_000);

  const { error } = await db.from("email_verifications").upsert(
    {
      user_id: params.userId,
      purpose,
      code_hash: hash(code),
      expires_at: expires.toISOString(),
      attempts: 0,
      last_sent_at: new Date().toISOString(),
    },
    { onConflict: "user_id,purpose" },
  );
  if (error) return { ok: false, reason: "Could not send a code just now." };

  await sendEmail({
    to: params.email,
    subject:
      purpose === "reset"
        ? `${code} is your ${BRAND.name} password reset code`
        : `${code} is your ${BRAND.name} verification code`,
    text: [
      `Your ${BRAND.name} code is ${code}.`,
      "",
      `It expires in ${CODE_TTL_MINUTES} minutes.`,
      "",
      purpose === "reset"
        ? "If you did not ask to reset your password, ignore this — your"
        : "If you did not ask for this, you can ignore it — nobody can do anything",
      purpose === "reset"
        ? "password has not changed and nobody can change it without this code."
        : "with your address without this code.",
    ].join("\n"),
  });

  return { ok: true };
}

export interface CheckResult {
  ok: boolean;
  reason?: string;
}

const MESSAGES: Record<string, string> = {
  no_code: "Ask for a new code — this one is no longer waiting.",
  expired: "That code has expired. Ask for a new one.",
  too_many: "Too many wrong attempts. Ask for a new code.",
  wrong: "That code is not right.",
};

export async function checkCode(params: {
  userId: string;
  code: string;
  purpose?: CodePurpose;
}): Promise<CheckResult> {
  const db = createAdminSupabase();
  const { data, error } = await db.rpc("verify_email_code", {
    p_user_id: params.userId,
    p_hash: hash(params.code),
    p_max: MAX_ATTEMPTS,
    p_purpose: params.purpose ?? "signup",
  });

  if (error) return { ok: false, reason: "Could not check that code." };
  const row = data?.[0];
  if (row?.ok) return { ok: true };
  return { ok: false, reason: MESSAGES[row?.reason ?? "wrong"] ?? "That code is not right." };
}

/** Constant-time compare, for anywhere a code is matched outside the database. */
export function codesMatch(a: string, b: string): boolean {
  const left = Buffer.from(hash(a));
  const right = Buffer.from(hash(b));
  return left.length === right.length && timingSafeEqual(left, right);
}
