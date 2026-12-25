import "server-only";

import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/rate-limit";
import type { Json } from "@/lib/db/types";

/**
 * The trail for things an attacker would do: wrong passwords, lockouts,
 * resets. Written to security_events and to the Worker log, so a spike shows
 * up in Cloudflare's dashboard without a query.
 *
 * Addresses are hashed. Someone typing a stranger's address into the sign-in
 * form should not put that address on file.
 */

export type SecurityEventName =
  | "signin.success"
  | "signin.failure"
  | "signin.locked"
  | "signup.existing_address"
  | "password.reset_requested"
  | "password.reset_failed"
  | "password.changed"
  | "rate_limit.exceeded";

export function hashEmail(email: string): string {
  return createHash("sha256")
    .update(`security:${email.trim().toLowerCase()}`)
    .digest("hex");
}

export async function logSecurityEvent(input: {
  event: SecurityEventName;
  request: Request;
  userId?: string | null;
  email?: string | null;
  metadata?: Record<string, Json>;
}): Promise<void> {
  const ip = clientIp(input.request);
  const emailHash = input.email ? hashEmail(input.email) : null;

  console.warn(
    "[security]",
    JSON.stringify({
      event: input.event,
      userId: input.userId ?? null,
      emailHash: emailHash?.slice(0, 12) ?? null,
      ip,
      ...input.metadata,
    }),
  );

  // Like the audit log: a record that cannot be written must never take down
  // the sign-in it describes, whether the insert fails or throws.
  try {
    const { error } = await createAdminSupabase()
      .from("security_events")
      .insert({
        event: input.event,
        user_id: input.userId ?? null,
        email_hash: emailHash,
        ip_address: ip,
        user_agent: input.request.headers.get("user-agent")?.slice(0, 500) ?? null,
        metadata: (input.metadata ?? {}) as Json,
      });
    if (error) throw new Error(error.message);
  } catch (error) {
    console.error(
      "[security] write failed",
      input.event,
      error instanceof Error ? error.message : error,
    );
  }
}
