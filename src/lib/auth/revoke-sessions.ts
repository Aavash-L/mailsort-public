import "server-only";

import { createClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { publicEnv } from "@/lib/env";

/**
 * Signs an account out everywhere, after its password has changed.
 *
 * Supabase's admin API revokes sessions by token, not by user id, so this
 * signs in once with the new password — on a throwaway client that keeps
 * nothing and sets no cookie — and uses that token to end every session the
 * account has, the new one included.
 *
 * Returns whether it worked. A failure is reported rather than thrown: the
 * password has already changed, and refusing to say so would leave the
 * person unsure which password is now theirs.
 */
export async function revokeAllSessions(
  email: string,
  newPassword: string,
): Promise<boolean> {
  const scratch = createClient(
    publicEnv.supabaseUrl,
    publicEnv.supabasePublishableKey,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  const { data, error } = await scratch.auth.signInWithPassword({
    email,
    password: newPassword,
  });
  if (error || !data.session) {
    console.error("[auth] could not open a session to revoke", error?.message);
    return false;
  }

  const { error: revokeError } = await createAdminSupabase().auth.admin.signOut(
    data.session.access_token,
    "global",
  );
  if (revokeError) {
    console.error("[auth] session revoke failed", revokeError.message);
    return false;
  }
  return true;
}
