import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { overIpLimit } from "@/lib/rate-limit";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  provider: z.enum(["google", "microsoft"]).default("google"),
});

/** Joining the queue when Gmail signups are closed. */
export async function POST(request: NextRequest) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "That doesn't look like an email address." }, { status: 400 });
  }

  // Unauthenticated and it writes a row. Without a cap this is a free way to
  // fill a table and a mailing list with addresses nobody asked to add.
  if (await overIpLimit({ request, name: "waitlist", perHour: 10 })) {
    return NextResponse.json(
      { error: "Too many requests. Try again in an hour." },
      { status: 429 },
    );
  }

  const db = createAdminSupabase();
  const { error } = await db
    .from("waitlist")
    .upsert(
      { email: parsed.data.email, provider: parsed.data.provider },
      { onConflict: "email", ignoreDuplicates: true },
    );

  // Joining twice is not an error the person needs to hear about.
  if (error) {
    console.error("[waitlist]", error.message);
    return NextResponse.json({ error: "Could not add you just now." }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
