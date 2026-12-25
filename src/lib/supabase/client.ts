"use client";

import { createBrowserClient } from "@supabase/ssr";
import { publicEnv } from "@/lib/env";
import type { Database } from "@/lib/db/types";
import { SESSION_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";

export function createClient() {
  return createBrowserClient<Database>(
    publicEnv.supabaseUrl,
    publicEnv.supabasePublishableKey,
    { cookieOptions: SESSION_COOKIE_OPTIONS },
  );
}
