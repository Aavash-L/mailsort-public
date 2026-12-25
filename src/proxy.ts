import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { isSafeRedirectPath } from "@/lib/safe-redirect";
import { isCrossSiteWrite } from "@/lib/csrf";
import { isOversizedBody } from "@/lib/request-size";
import {
  applySecurityHeaders,
  httpsUrl,
  isPlainHttp,
} from "@/lib/security-headers";

const PROTECTED_PREFIXES = ["/app"];
const AUTH_ROUTES = ["/sign-in"];

export default async function proxy(request: NextRequest) {
  const secure = <T extends { headers: Headers }>(response: T) =>
    applySecurityHeaders(response, request);

  // Before anything reads a cookie. A session cookie that travels in clear on
  // a shared network is a session anyone on it can take, and 308 preserves
  // the method so a POST is not silently turned into a GET.
  if (isPlainHttp(request)) {
    return secure(NextResponse.redirect(httpsUrl(request), 308));
  }

  // Before the session round-trip: a forged write should cost us nothing.
  if (isCrossSiteWrite(request)) {
    return secure(NextResponse.json({ error: "forbidden" }, { status: 403 }));
  }

  // Every body we accept is a short JSON document. Refusing a large one here
  // means no route ever buffers it.
  if (isOversizedBody(request)) {
    return secure(
      NextResponse.json({ error: "request too large" }, { status: 413 }),
    );
  }

  const { response, user } = await updateSession(request);
  const { pathname } = request.nextUrl;

  const needsAuth = PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );

  if (needsAuth && !user) {
    const url = new URL("/sign-in", request.nextUrl.origin);
    if (isSafeRedirectPath(pathname)) url.searchParams.set("next", pathname);
    return secure(NextResponse.redirect(url));
  }

  if (user && AUTH_ROUTES.includes(pathname)) {
    return secure(
      NextResponse.redirect(new URL("/app", request.nextUrl.origin)),
    );
  }

  return secure(response);
}

export const config = {
  matcher: [
    // Everything except static assets, the dev server's hot-reload socket,
    // and the auth callbacks, which manage their own cookies.
    "/((?!_next/static|_next/image|_next/webpack-hmr|_next/hmr|favicon.ico|api/auth|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
