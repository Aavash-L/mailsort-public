import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { isCrossSiteWrite } from "@/lib/csrf";

/**
 * Signing out takes an empty POST, which is the one shape a cross-site form
 * can send with the user's cookies attached. Without an origin check any page
 * on the internet could log our users out by embedding a hidden form — not
 * dangerous, but a nuisance someone else gets to trigger.
 */
export async function POST(request: NextRequest) {
  if (isCrossSiteWrite(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const supabase = await createServerSupabase();
  await supabase.auth.signOut();
  return NextResponse.redirect(new URL("/", request.nextUrl.origin), {
    status: 303,
  });
}
