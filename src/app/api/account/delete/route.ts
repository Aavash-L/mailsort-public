import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { deleteEverything } from "@/lib/orgs/delete-data";
import { failure } from "@/lib/api";

const bodySchema = z.object({
  /** Typing the address is the confirmation; a checkbox is too easy to click. */
  confirmEmail: z.string().email(),
});

export async function POST(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "confirmation required" }, { status: 400 });
  }

  if (parsed.data.confirmEmail.toLowerCase() !== user.email.toLowerCase()) {
    return NextResponse.json(
      { error: "That is not the email address on this account." },
      { status: 400 },
    );
  }

  try {
    const report = await deleteEverything({ userId: user.id, request });

    // Sign out on the way through; the account behind this session is gone.
    const supabase = await createServerSupabase();
    await supabase.auth.signOut();

    return NextResponse.json({ ok: true, report });
  } catch (error) {
    return failure(error, "Could not delete your data");
  }
}

export const maxDuration = 300;
