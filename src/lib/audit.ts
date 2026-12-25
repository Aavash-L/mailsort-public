import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
// The same reading the rate limiter uses. Cloudflare sets cf-connecting-ip;
// x-forwarded-for can carry whatever the client put in it first.
import { clientIp } from "@/lib/rate-limit";
import type { ActorType, Json } from "@/lib/db/types";

export interface AuditInput {
  orgId: string;
  action: string;
  actorUserId?: string | null;
  actorType?: ActorType;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, Json>;
  request?: Request;
}

/**
 * Append-only trail of everything consequential. Never called with email
 * content — only ids, folder paths and reasons.
 */
export async function recordAudit(input: AuditInput): Promise<void> {
  const db = createAdminSupabase();
  const { error } = await db.from("audit_log").insert({
    org_id: input.orgId,
    actor_user_id: input.actorUserId ?? null,
    actor_type: input.actorType ?? "user",
    action: input.action,
    target_type: input.targetType ?? null,
    target_id: input.targetId ?? null,
    metadata: (input.metadata ?? {}) as Json,
    ip_address: input.request ? clientIp(input.request) : null,
    user_agent: input.request?.headers.get("user-agent") ?? null,
  });
  // An audit write must never take down the operation it is describing.
  if (error) console.error("[audit] write failed", input.action, error.message);
}
