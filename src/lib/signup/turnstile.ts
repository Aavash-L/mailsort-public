import "server-only";

/**
 * Cloudflare Turnstile.
 *
 * Skipped entirely when unconfigured, so local development and tests need no
 * key. That is deliberate but worth knowing: an unset TURNSTILE_SECRET_KEY in
 * production means the signup form has no bot check at all.
 */
const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function isTurnstileConfigured(): boolean {
  return !!process.env.TURNSTILE_SECRET_KEY;
}

export async function verifyTurnstile(
  token: string | undefined,
  ip: string | null,
): Promise<boolean> {
  if (!isTurnstileConfigured()) return true;
  if (!token) return false;

  try {
    const body = new URLSearchParams({
      secret: process.env.TURNSTILE_SECRET_KEY!,
      response: token,
    });
    if (ip) body.set("remoteip", ip);

    const response = await fetch(VERIFY_URL, { method: "POST", body });
    const json = (await response.json()) as { success?: boolean };
    return json.success === true;
  } catch (error) {
    // Cloudflare being unreachable should not close the front door.
    console.error("[turnstile]", error);
    return true;
  }
}
