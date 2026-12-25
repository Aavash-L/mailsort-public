/**
 * Signs requests between the Worker and services/imap-poller.
 *
 * Neither side is reachable only from the other, so each request carries an
 * HMAC over a timestamp, the direction and the exact body. The direction is
 * part of the signed string so a request one side sent can never be replayed
 * back at it; the timestamp bounds replay to a few minutes.
 *
 * WebCrypto only, so the same file runs on Workers and on Node.
 */

export const SIGNATURE_HEADER = "x-mailsort-signature";

/** Wide enough for clock skew between Cloudflare and Fly, narrow enough to matter. */
export const MAX_SKEW_MS = 5 * 60 * 1000;

export type SignedDirection = "app-to-poller" | "poller-to-app";

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function signedString(direction: SignedDirection, timestamp: number, body: string) {
  return `${direction}.${timestamp}.${body}`;
}

export async function signBody(params: {
  secret: string;
  direction: SignedDirection;
  body: string;
  now?: number;
}): Promise<string> {
  const timestamp = params.now ?? Date.now();
  const mac = await hmacHex(
    params.secret,
    signedString(params.direction, timestamp, params.body),
  );
  return `t=${timestamp},v1=${mac}`;
}

export async function verifySignature(params: {
  secret: string;
  direction: SignedDirection;
  body: string;
  header: string | null | undefined;
  now?: number;
}): Promise<boolean> {
  if (!params.header || params.secret.length < 32) return false;

  const parts = new Map(
    params.header.split(",").map((part) => {
      const index = part.indexOf("=");
      return [part.slice(0, index).trim(), part.slice(index + 1).trim()] as const;
    }),
  );
  const timestamp = Number(parts.get("t"));
  const given = parts.get("v1");
  if (!Number.isFinite(timestamp) || !given) return false;

  const now = params.now ?? Date.now();
  if (Math.abs(now - timestamp) > MAX_SKEW_MS) return false;

  const expected = await hmacHex(
    params.secret,
    signedString(params.direction, timestamp, params.body),
  );
  return constantTimeEqual(expected, given);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
