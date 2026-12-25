import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { checkCode, issueCode } from "@/lib/signup/codes";

const checkSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/) });

/** Entering the six digits. */
export async function POST(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const parsed = checkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "That should be six digits." }, { status: 400 });
  }

  const result = await checkCode({ userId: user.id, code: parsed.data.code });
  if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json({ ok: true });
}

/** Asking for another one. */
export async function PUT() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const db = createAdminSupabase();
  const { data: row } = await db
    .from("users")
    .select("verified_at")
    .eq("id", user.id)
    .maybeSingle<{ verified_at: string | null }>();
  if (row?.verified_at) return NextResponse.json({ ok: true, alreadyVerified: true });

  const issued = await issueCode({ userId: user.id, email: user.email });
  if (!issued.ok) {
    return NextResponse.json(
      { error: issued.reason, retryAfterSeconds: issued.retryAfterSeconds },
      { status: 429 },
    );
  }
  return NextResponse.json({ ok: true });
}
