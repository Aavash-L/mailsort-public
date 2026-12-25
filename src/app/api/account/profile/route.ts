import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { failure } from "@/lib/api";

const bodySchema = z.object({
  fullName: z.string().trim().min(1).max(80),
});

/** The only profile field worth editing: the provider owns the rest. */
export async function PATCH(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "A name can't be empty." }, { status: 400 });
  }

  try {
    // As the caller, so RLS enforces that they can only edit themselves.
    const supabase = await createServerSupabase();
    const { error } = await supabase
      .from("users")
      .update({ full_name: parsed.data.fullName })
      .eq("id", user.id);

    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true, fullName: parsed.data.fullName });
  } catch (error) {
    return failure(error, "Could not save that");
  }
}
