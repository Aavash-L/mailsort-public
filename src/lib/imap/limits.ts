import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { overIpLimit } from "@/lib/rate-limit";

/**
 * Every attempt is a real login against someone's mail provider. Without a
 * limit the form is a password oracle, and a burst of failures can get the
 * person's own account locked by Yahoo. Per user and per IP.
 */
export const ATTEMPTS_PER_USER_PER_HOUR = 10;
export const ATTEMPTS_PER_IP_PER_HOUR = 20;

export async function tooManyImapAttempts(request: Request, userId: string): Promise<boolean> {
  const { data } = await createAdminSupabase().rpc("consume_rate_limit", {
    p_key: `imap-connect:user:${userId}`,
    p_window_seconds: 3600,
    p_limit: ATTEMPTS_PER_USER_PER_HOUR,
  });
  if (data?.[0] && !data[0].allowed) return true;
  return overIpLimit({ request, name: "imap-connect", perHour: ATTEMPTS_PER_IP_PER_HOUR });
}
