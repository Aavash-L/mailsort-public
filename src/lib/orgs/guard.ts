import "server-only";

import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { rejectCrossSiteWrite } from "@/lib/api";
import type { OrgRole } from "@/lib/db/types";

/**
 * Every org route proves membership before doing anything. RLS does the real
 * enforcement; this exists so the API answers with a clear status instead of
 * an empty result.
 */
export async function authorizeOrg(
  orgId: string,
  minimum: OrgRole = "member",
  request: Request,
): Promise<{ user: SessionUser; role: OrgRole } | NextResponse> {
  const denied = rejectCrossSiteWrite(request);
  if (denied) return denied;

  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from("memberships")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle<{ role: OrgRole }>();

  if (!data) {
    // Same answer whether the org does not exist or is not theirs.
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  if (rank(data.role) < rank(minimum)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  return { user, role: data.role };
}

function rank(role: OrgRole): number {
  return role === "owner" ? 3 : role === "admin" ? 2 : 1;
}
