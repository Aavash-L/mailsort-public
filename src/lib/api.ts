import "server-only";

import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { isCrossSiteWrite } from "@/lib/csrf";
import { recordAudit } from "@/lib/audit";
import { BLOCKED_MESSAGE } from "@/lib/moderation/hate";

/**
 * Route handlers use the service role to reach provider tokens, so every one
 * of them has to prove the caller may touch this mailbox first. RLS does that
 * check for us: ask as the user, and a mailbox they cannot see returns nothing.
 *
 * The request is required, not optional, so a new route cannot quietly skip
 * the origin check by forgetting an argument. The proxy rejects a forged
 * write before it ever reaches here; this is the second layer, and it is the
 * only one covering /api/auth, which the proxy does not match.
 */
export async function authorizeMailbox(
  mailboxId: string,
  request: Request,
): Promise<{ user: SessionUser } | NextResponse> {
  const denied = rejectCrossSiteWrite(request);
  if (denied) return denied;

  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from("mailboxes")
    .select("id")
    .eq("id", mailboxId)
    .maybeSingle<{ id: string }>();

  if (!data) {
    // Same response whether it does not exist or is not theirs.
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  return { user };
}

/**
 * 403 for a write the browser was told to make by another site.
 *
 * The proxy already rejects these before they reach a route. This is the
 * second layer, and the only one covering /api/auth, which the proxy's
 * matcher deliberately skips so the OAuth callbacks can manage their own
 * cookies.
 */
export function rejectCrossSiteWrite(request: Request): NextResponse | null {
  if (!isCrossSiteWrite(request)) return null;
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

/**
 * The answer to a message caught by the hate filter. The attempt is recorded
 * — where it happened, never what was typed — and no AI request is charged.
 */
export async function hateBlocked(params: {
  orgId: string | null;
  userId: string;
  mailboxId: string;
  surface: "assistant" | "onboarding";
  request: Request;
}) {
  if (params.orgId) {
    await recordAudit({
      orgId: params.orgId,
      actorUserId: params.userId,
      action: "ai.message_blocked",
      targetType: "mailbox",
      targetId: params.mailboxId,
      metadata: { surface: params.surface },
      request: params.request,
    });
  }
  return NextResponse.json({ error: BLOCKED_MESSAGE, code: "blocked" }, { status: 422 });
}

export function failure(error: unknown, fallback = "Something went wrong") {
  const message = error instanceof Error ? error.message : fallback;
  console.error("[api]", message);
  return NextResponse.json({ error: message }, { status: 400 });
}
