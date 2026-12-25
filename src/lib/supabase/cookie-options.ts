/**
 * How the session cookie is written, shared by the browser, server and proxy
 * clients so all three agree.
 *
 * Secure in production: the proxy already refuses plain http, and this makes
 * the browser refuse to send the session over it too. Not httpOnly — the
 * browser client reads the session to tell the static pages who is signed
 * in, and @supabase/ssr needs it readable to refresh. SameSite=Lax keeps it
 * off cross-site POSTs, which the CSRF guard also checks independently.
 */
export const SESSION_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
} as const;
