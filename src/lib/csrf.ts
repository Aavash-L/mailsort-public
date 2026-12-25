/**
 * One answer to "did another site tell the browser to make this write?".
 *
 * Deliberately dependency-free: the proxy runs in the middleware runtime and
 * the route guards run in Node, and both have to agree. Two copies of this
 * logic would drift, and the half that drifts is the half nobody tests.
 *
 * A JSON body is not the protection it appears to be. A cross-site form can
 * post `enctype="text/plain"` with a JSON-shaped body, and `Request.json()`
 * parses it without consulting the content type.
 */

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Authenticated by a signature on the body rather than by a cookie, and
 * called by servers that send no browser headers at all. An origin rule would
 * reject every real delivery.
 */
export const SIGNED_ENDPOINTS = ["/api/webhooks/", "/api/inngest", "/api/internal/"];

export function isSignedEndpoint(pathname: string): boolean {
  return SIGNED_ENDPOINTS.some((prefix) => pathname.startsWith(prefix));
}

export function isCrossSiteWrite(request: Request): boolean {
  if (!WRITES.has(request.method.toUpperCase())) return false;

  const url = new URL(request.url);
  if (isSignedEndpoint(url.pathname)) return false;

  // Sec-Fetch-Site is the real check in any current browser. "none" is a
  // typed address or a bookmark, which no other site can cause.
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).origin !== url.origin;
    } catch {
      return true;
    }
  }

  /**
   * No origin signal at all, so we cannot tell a stripped-header browser from
   * curl. Fall back to what actually makes forgery possible: cookies. A
   * request carrying none has no session to ride on — it is somebody's
   * script, not somebody's victim.
   */
  return (request.headers.get("cookie") ?? "").length > 0;
}
