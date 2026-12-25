import "server-only";

import type { NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/supabase/admin";

/**
 * Per-IP throttling for endpoints anyone can reach without an account.
 *
 * The counters that already exist are keyed on an email address, which is the
 * right shape for "do not mail this person twenty codes" but does nothing
 * about one client walking a list of addresses. Both limits are needed and
 * they guard different things.
 */

export function clientIp(request: NextRequest | Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null
  );
}

/**
 * True when the caller is over the limit and should be refused.
 *
 * A request with no usable IP is allowed through rather than blocked: this is
 * abuse control, and the endpoints behind it have their own per-address limits
 * to fall back on.
 */
export async function overIpLimit(params: {
  request: NextRequest | Request;
  name: string;
  perHour: number;
  windowSeconds?: number;
}): Promise<boolean> {
  const ip = clientIp(params.request);
  if (!ip) return false;

  const { data } = await createAdminSupabase().rpc("consume_rate_limit", {
    p_key: `${params.name}:${ip}`,
    p_window_seconds: params.windowSeconds ?? 3600,
    p_limit: params.perHour,
  });

  return Boolean(data?.[0] && !data[0].allowed);
}
