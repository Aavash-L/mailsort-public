import "server-only";

import { SIGNATURE_HEADER, signBody, verifySignature } from "@/lib/internal/signature";
import { ProviderError } from "@/lib/providers/errors";

/**
 * The Worker's side of services/imap-poller. Workers cannot hold the
 * long-lived TCP an IMAP session needs, so every IMAP operation is a signed
 * POST to the poller, and the poller calls back here with new mail.
 */

export interface ImapServiceConfig {
  url: string;
  secret: string;
}

/** Null when this deployment has no poller, so the UI can hide Yahoo. */
export function imapServiceConfig(): ImapServiceConfig | null {
  const url = process.env.IMAP_SERVICE_URL;
  const secret = process.env.IMAP_SERVICE_SECRET;
  if (!url || !secret || secret.length < 32) return null;
  return { url: url.replace(/\/$/, ""), secret };
}

export function isImapConfigured(): boolean {
  return imapServiceConfig() !== null;
}

/** POSTs a pre-encoded body to the poller and returns the raw text. */
export async function callImapService(
  path: string,
  body: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const config = imapServiceConfig();
  if (!config) {
    throw new ProviderError("invalid_request", "Yahoo Mail isn't available on this deployment yet.");
  }

  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(`${config.url}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SIGNATURE_HEADER]: await signBody({ secret: config.secret, direction: "app-to-poller", body }),
      },
      body,
      signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
    });
  } catch (error) {
    throw new ProviderError("network", "Couldn't reach the mail service. Try again in a minute.", {
      cause: error,
    });
  }

  if (response.status >= 500) {
    throw new ProviderError("server_error", "The mail service had a problem. Try again in a minute.", {
      status: response.status,
    });
  }
  if (!response.ok) {
    // 400/401/413 are our own mistakes, not the user's; never retry them.
    throw new ProviderError("invalid_request", `The mail service refused the request (${response.status})`, {
      status: response.status,
    });
  }
  return response.text();
}

/** For the routes the poller calls. The raw body must be what was signed. */
export async function verifyFromPoller(request: Request): Promise<{ ok: true; body: string } | { ok: false }> {
  const config = imapServiceConfig();
  if (!config) return { ok: false };
  const body = await request.text();
  const ok = await verifySignature({
    secret: config.secret,
    direction: "poller-to-app",
    body,
    header: request.headers.get(SIGNATURE_HEADER),
  });
  return ok ? { ok: true, body } : { ok: false };
}

/** Drops the poller's open connection for a mailbox. Best effort. */
export async function forgetImapSession(mailboxId: string): Promise<void> {
  if (!isImapConfigured()) return;
  await callImapService("/v1/forget", JSON.stringify({ mailboxId }), { timeoutMs: 10_000 });
}

export interface ImapServiceHealth {
  configured: boolean;
  ok: boolean;
  /** One short phrase for the admin page. Never a stack trace. */
  detail: string;
  polling: number | null;
}

/**
 * Is the poller up? Unsigned, because /healthz is: it says nothing a
 * stranger could use, and a health check that needs a secret is one more
 * thing that can wrongly report an outage.
 */
export async function imapServiceHealth(): Promise<ImapServiceHealth> {
  const config = imapServiceConfig();
  if (!config) {
    return { configured: false, ok: false, detail: "Not configured", polling: null };
  }
  try {
    // No `cache` option: this file is also compiled for the poller, where
    // fetch has no such field. /healthz answers with no-store anyway.
    const response = await fetch(`${config.url}/healthz`, {
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) {
      return { configured: true, ok: false, detail: `answered ${response.status}`, polling: null };
    }
    const body = (await response.json()) as { instance?: string; polling?: number };
    return {
      configured: true,
      ok: true,
      detail: body.instance ? `machine ${body.instance}` : "healthy",
      polling: body.polling ?? null,
    };
  } catch (error) {
    return {
      configured: true,
      ok: false,
      detail: error instanceof Error && error.name === "TimeoutError" ? "timed out" : "unreachable",
      polling: null,
    };
  }
}
