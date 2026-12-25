/**
 * Response headers that close off whole classes of attack, and the check that
 * a request arrived over TLS.
 *
 * Kept dependency-free and separate from the proxy so the rules can be tested
 * directly, and so a route that bypasses the proxy can still apply them.
 */

/**
 * Cloudflare terminates TLS, so the Worker sees http on the inside of an https
 * request. `x-forwarded-proto` is what actually says how the browser connected.
 * Trusting it is only safe because nothing reaches this Worker except through
 * Cloudflare's edge, which overwrites the header.
 */
export function isPlainHttp(request: Request): boolean {
  // `next dev` and `wrangler dev` serve plain http on a loopback address, and
  // there is no certificate to upgrade to. Nothing outside the machine can
  // reach these hosts, so nothing travels in clear.
  if (isLoopback(request)) return false;
  const forwarded = request.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]!.trim() === "http";
  return new URL(request.url).protocol === "http:";
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLoopback(request: Request): boolean {
  return LOOPBACK.has(new URL(request.url).hostname);
}

export function httpsUrl(request: Request): string {
  const url = new URL(request.url);
  url.protocol = "https:";
  url.port = "";
  return url.toString();
}

/**
 * The content policy.
 *
 * 'unsafe-inline' on styles is Tailwind's inline critical CSS, and on scripts
 * is Next's hydration bootstrap — removing either needs a nonce threaded
 * through the streaming renderer, which is a real change rather than a header.
 * The value is still worth having: it is what stops an injected <script src>
 * pointing anywhere we did not name.
 */
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "connect-src 'self' https://*.supabase.co https://challenges.cloudflare.com",
  "upgrade-insecure-requests",
].join("; ");

export const SECURITY_HEADERS: Record<string, string> = {
  // Two years, subdomains included. Once a browser has seen this it will not
  // make a plaintext request to us again, which is the half of the HTTPS
  // problem a redirect cannot solve — the redirect itself travels in clear.
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  // Belt and braces with frame-ancestors, for anything that predates CSP.
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // Nothing here needs a camera, a microphone or a location.
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Content-Security-Policy": CSP,
};

/**
 * Loopback only, where `next dev` is serving: `upgrade-insecure-requests`
 * would send every script to an https port that is not listening, React's
 * development build needs eval for its stack traces, and hot reload talks
 * over a websocket. None of it applies to a deployed page.
 */
const LOCAL_CSP = CSP.replace("; upgrade-insecure-requests", "")
  .replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")
  .replace("connect-src 'self'", "connect-src 'self' ws:");

export function applySecurityHeaders<T extends { headers: Headers }>(
  response: T,
  request?: Request,
): T {
  const local = request ? isLoopback(request) : false;
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(
      name,
      local && name === "Content-Security-Policy" ? LOCAL_CSP : value,
    );
  }
  return response;
}
