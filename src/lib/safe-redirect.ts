/**
 * Somewhere inside this app, and demonstrably nowhere else.
 *
 * `startsWith("/")` is not enough. A protocol-relative path like //evil.com
 * passes it and resolves to a different origin entirely, which turns a
 * legitimate sign-in into a redirect to an attacker's page — one that can then
 * show a convincing "session expired, sign in again" form borrowing this
 * domain's credibility. Browsers also fold backslashes into slashes, so
 * /\evil.com is the same attack wearing a hat.
 */
export const DEFAULT_REDIRECT = "/app";

export function isSafeRedirectPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (!value.startsWith("/")) return false;

  // Protocol-relative (//host) and the backslash variants browsers normalise.
  if (/^[/\\]{2}/.test(value)) return false;
  if (value.includes("\\")) return false;

  // A scheme cannot appear in a path, and control characters have no business
  // in one either — both are used to smuggle past naive checks.
  if (/^\/+[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;

  return true;
}

/**
 * The last word before a redirect is issued. Resolves the candidate against
 * the real origin and refuses anything that lands elsewhere, so a parsing
 * quirk cannot get past the checks above.
 */
export function safeRedirect(
  value: unknown,
  origin: string,
  fallback: string = DEFAULT_REDIRECT,
): string {
  if (!isSafeRedirectPath(value)) return fallback;

  try {
    const resolved = new URL(value, origin);
    if (resolved.origin !== new URL(origin).origin) return fallback;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}
