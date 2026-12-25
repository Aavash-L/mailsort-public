import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database } from "@/lib/db/types";

let cached: SupabaseClient<Database> | null = null;

/**
 * Service-role client. Bypasses RLS, so it is only for background jobs,
 * webhooks and the OAuth callback — never reachable from a client component.
 * Always scope queries by org_id/mailbox_id by hand when using it.
 */
export function createAdminSupabase(): SupabaseClient<Database> {
  if (cached) return cached;
  const env = serverEnv();
  cached = createClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  return cached;
}
