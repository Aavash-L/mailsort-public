import "server-only";

import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sendEmail, operatorAddress } from "@/lib/email/send";
import { BRAND } from "@/lib/brand";

/**
 * Google's hundred.
 *
 * An unverified OAuth project may ever grant access to 100 distinct accounts.
 * The count is for the lifetime of the project and cannot be reset, so this
 * is not a quota that recovers — it is a wall, and only verification moves it.
 *
 * Consequences worth stating plainly: a user who disconnects, or deletes
 * their account, does not give the slot back, because Google does not. And a
 * person turned away at the wall must be turned away *before* Google sees
 * them, since consent is what spends the slot — refusing them in our callback
 * would be too late.
 */

export const GOOGLE_SLOT_CAP = 100;
/** Verification takes weeks; forty is where there is still time to start. */
export const WARN_AT = 40;
export const BANNER_AT = 50;
/** Ten in reserve, for the people already mid-signup when we close. */
export const CLOSE_AT = 90;

export function googleVerified(): boolean {
  const value = process.env.GOOGLE_VERIFIED?.trim().toLowerCase();
  return value === "1" || value === "true";
}

export interface SlotState {
  used: number;
  /**
   * Null once verification lifts the cap. Deliberately not Infinity: this
   * crosses a JSON boundary, where Infinity becomes null anyway, and a
   * comparison against the silently-converted value reads as "no room left".
   */
  cap: number | null;
  remaining: number | null;
  /** True once verification lifts the cap; every other field is then moot. */
  unlimited: boolean;
  showBanner: boolean;
  signupsOpen: boolean;
}

export function describeSlots(used: number): SlotState {
  if (googleVerified()) {
    return {
      used,
      cap: null,
      remaining: null,
      unlimited: true,
      showBanner: false,
      signupsOpen: true,
    };
  }
  return {
    used,
    cap: GOOGLE_SLOT_CAP,
    remaining: Math.max(0, GOOGLE_SLOT_CAP - used),
    unlimited: false,
    showBanner: used >= BANNER_AT,
    signupsOpen: used < CLOSE_AT,
  };
}

export async function googleSlots(): Promise<SlotState> {
  if (googleVerified()) return describeSlots(0);
  const db = createAdminSupabase();
  const { data } = await db.rpc("google_slots_used");
  return describeSlots(data ?? 0);
}

/**
 * The subject is hashed because this row outlives the account it came from.
 * Recognising an account we have already counted needs no more than that.
 */
export function hashSubject(subject: string): string {
  return createHash("sha256").update(`google:${subject}`).digest("hex");
}

/**
 * Records a Google account against the cap. Returns the state afterwards.
 *
 * Called after consent, when the slot is already spent — this is bookkeeping,
 * not a gate. The gate lives in the authorize route, before Google is reached.
 */
export async function claimGoogleSlot(subject: string): Promise<SlotState> {
  if (googleVerified()) return describeSlots(0);

  const db = createAdminSupabase();
  const { data, error } = await db.rpc("claim_google_slot", {
    p_subject_hash: hashSubject(subject),
  });
  if (error) {
    // Never block a sign-in over bookkeeping; the count self-corrects.
    console.error("[google slots] claim failed", error.message);
    return googleSlots();
  }

  const row = data?.[0];
  const state = describeSlots(row?.used ?? 0);
  if (row?.first_time) await maybeWarn(state);
  return state;
}

/** One email, once, at the point where starting verification still fits. */
async function maybeWarn(state: SlotState): Promise<void> {
  if (state.unlimited || state.used < WARN_AT) return;

  const to = operatorAddress();
  if (!to) return;

  const db = createAdminSupabase();
  // Milestones rather than every signup past forty.
  const milestone = state.used >= CLOSE_AT ? CLOSE_AT
    : state.used >= BANNER_AT ? BANNER_AT
    : WARN_AT;
  const { data: firstTime } = await db.rpc("claim_alert", {
    p_key: `google-slots-${milestone}`,
  });
  if (!firstTime) return;

  await sendEmail({
    to,
    subject:
      milestone >= CLOSE_AT
        ? `${BRAND.name}: Gmail signups have closed (${state.used}/${GOOGLE_SLOT_CAP})`
        : `${BRAND.name}: ${state.used} of ${GOOGLE_SLOT_CAP} Gmail slots used`,
    text: [
      `${state.used} of ${GOOGLE_SLOT_CAP} Google accounts have authorised ${BRAND.name}.`,
      "",
      "This cap is for the lifetime of the Cloud project and cannot be reset.",
      "Only OAuth verification lifts it, and that takes weeks: brand review",
      "first, then a CASA assessment with an authorised lab.",
      "",
      milestone >= CLOSE_AT
        ? `New Gmail signups are now closed and are going to the waitlist. Outlook is unaffected.`
        : `New Gmail signups close automatically at ${CLOSE_AT}, leaving ten in hand.`,
      "",
      "Start at: https://console.cloud.google.com/auth/verification",
    ].join("\n"),
  });
}
