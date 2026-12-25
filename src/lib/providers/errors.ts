/**
 * A shared vocabulary of failures, so the classification pipeline can decide
 * retry / back off / re-auth / give up without knowing which provider it is
 * talking to.
 */
export type ProviderErrorCode =
  | "rate_limited"
  | "auth_expired"
  | "forbidden"
  | "not_found"
  | "cursor_expired"
  | "invalid_request"
  | "conflict"
  | "server_error"
  | "network"
  | "unknown";

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly options: {
      status?: number;
      retryAfterMs?: number;
      providerCode?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    if (options.cause !== undefined) this.cause = options.cause;
  }

  get status(): number | undefined {
    return this.options.status;
  }

  get retryAfterMs(): number | undefined {
    return this.options.retryAfterMs;
  }

  /** Worth another attempt on its own; the caller need not involve a human. */
  get isRetryable(): boolean {
    return (
      this.code === "rate_limited" ||
      this.code === "server_error" ||
      this.code === "network"
    );
  }

  /** The grant is gone. Stop retrying and ask the user to reconnect. */
  get needsReauth(): boolean {
    return this.code === "auth_expired";
  }
}

/** Maps an HTTP status onto the shared vocabulary. */
export function codeForStatus(status: number): ProviderErrorCode {
  if (status === 401) return "auth_expired";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 410) return "cursor_expired";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  if (status >= 400) return "invalid_request";
  return "unknown";
}

/**
 * Retry-After is either seconds or an HTTP date. Returns null when absent or
 * unparseable, so callers fall back to their own backoff.
 */
export function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - Date.now());
}
