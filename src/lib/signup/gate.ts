import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";

/**
 * Whether this account has proved its address.
 *
 * The gate exists for one reason: an unproven account that reaches Google's
 * consent screen spends one of a hundred slots we can never recover. SSO
 * signups arrive already proven, because Google or Microsoft did the proving.
 */
export async function isVerified(userId: string): Promise<boolean> {
  const { data } = await createAdminSupabase()
    .from("users")
    .select("verified_at")
    .eq("id", userId)
    .maybeSingle<{ verified_at: string | null }>();
  return !!data?.verified_at;
}

/** Marks an SSO identity proven; they never see a code. */
export async function markVerifiedBySso(userId: string): Promise<void> {
  const db = createAdminSupabase();
  await db
    .from("users")
    .update({ verified_at: new Date().toISOString() })
    .eq("id", userId)
    .is("verified_at", null);
}
