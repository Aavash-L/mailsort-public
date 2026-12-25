/**
 * The ceiling on a request body, checked from its declared length.
 *
 * Every form and API call in the app sends a short JSON document; the largest
 * real one is an edited folder plan, a few kilobytes. A body far past that is
 * either a mistake or someone making the Worker buffer something it will only
 * throw away. Dependency-free so the proxy and the tests share one answer.
 */

export const MAX_BODY_BYTES = 256 * 1024;

/** Stripe and Graph batch several events into one delivery. */
export const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

/**
 * Inngest carries step state between retries and sets its own limits, which
 * are larger than anything a browser should send. It is authenticated by a
 * signature, so a stranger cannot use it to send a large body either.
 */
const UNCAPPED = ["/api/inngest"];

export function bodyLimitFor(pathname: string): number | null {
  if (UNCAPPED.some((prefix) => pathname.startsWith(prefix))) return null;
  if (pathname.startsWith("/api/webhooks/")) return MAX_WEBHOOK_BODY_BYTES;
  return MAX_BODY_BYTES;
}

export function isOversizedBody(request: Request): boolean {
  const declared = request.headers.get("content-length");
  if (!declared) return false;
  const limit = bodyLimitFor(new URL(request.url).pathname);
  if (limit === null) return false;
  const bytes = Number(declared);
  // A length that is not a number is not a request any client we serve sends.
  return !Number.isFinite(bytes) || bytes > limit;
}
