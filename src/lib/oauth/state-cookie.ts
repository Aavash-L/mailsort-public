import "server-only";

import { cookies } from "next/headers";
import { z } from "zod";
import { DEFAULT_REDIRECT, isSafeRedirectPath } from "@/lib/safe-redirect";

export const OAUTH_STATE_COOKIE = "mailsort_oauth";

export const oauthStateSchema = z.object({
  state: z.string().min(10),
  verifier: z.string().min(10),
  nonce: z.string().min(10),
  provider: z.enum(["google", "microsoft"]),
  /** "signin" mints a session; "connect" attaches a mailbox to the caller. */
  intent: z.enum(["signin", "connect"]),
  /** Where to land once the mailbox is wired up. */
  // Not merely "starts with a slash": see isSafeRedirectPath.
  redirectTo: z
    .string()
    .refine(isSafeRedirectPath, "unsafe redirect")
    .default(DEFAULT_REDIRECT),
  orgId: z.string().uuid().optional(),
  /** Shared-mailbox connections need an explicit address to delegate to. */
  sharedAddress: z.string().email().optional(),
  createdAt: z.number(),
});

export type OAuthState = z.infer<typeof oauthStateSchema>;

const TEN_MINUTES = 60 * 10;

export async function writeOAuthState(state: OAuthState): Promise<void> {
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE, JSON.stringify(state), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: TEN_MINUTES,
  });
}

export async function consumeOAuthState(
  expectedState: string,
): Promise<OAuthState | null> {
  const jar = await cookies();
  const raw = jar.get(OAUTH_STATE_COOKIE)?.value;
  jar.delete(OAUTH_STATE_COOKIE);
  if (!raw) return null;

  const parsed = oauthStateSchema.safeParse(safeJson(raw));
  if (!parsed.success) return null;

  // Constant-time-ish comparison; lengths are fixed by randomToken().
  if (parsed.data.state.length !== expectedState.length) return null;
  let diff = 0;
  for (let i = 0; i < expectedState.length; i++) {
    diff |= parsed.data.state.charCodeAt(i) ^ expectedState.charCodeAt(i);
  }
  if (diff !== 0) return null;

  if (Date.now() - parsed.data.createdAt > TEN_MINUTES * 1000) return null;
  return parsed.data;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
