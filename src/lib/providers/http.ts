import { ProviderError, codeForStatus, parseRetryAfter } from "./errors";

/**
 * Every provider call goes through here: bounded retries with exponential
 * backoff and jitter, a hard ceiling on concurrent requests per mailbox, and
 * Retry-After honoured when the provider bothers to send it.
 */

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /**
   * Throttling gets its own ceiling. Google meters per minute as well as per
   * second, so a 30s cap can retry four times inside a window that has not
   * reset and burn every attempt for nothing.
   */
  rateLimitMaxDelayMs: number;
  /** Injectable so tests do not actually sleep. */
  sleep: (ms: number) => Promise<void>;
  /** Injectable so backoff is deterministic under test. */
  jitter: () => number;
}

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  rateLimitMaxDelayMs: 75_000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  jitter: Math.random,
};

export function backoffDelay(
  attempt: number,
  policy: RetryPolicy,
  retryAfterMs?: number | null,
  throttled = false,
): number {
  const ceiling = throttled ? policy.rateLimitMaxDelayMs : policy.maxDelayMs;

  // The provider knows better than we do when it tells us.
  if (retryAfterMs != null && retryAfterMs >= 0) {
    return Math.min(retryAfterMs, ceiling);
  }
  // Throttling starts from a full second: sub-second retries against a
  // per-minute quota just spend attempts.
  const base = throttled ? Math.max(policy.baseDelayMs, 2_000) : policy.baseDelayMs;
  const exponential = base * 2 ** (attempt - 1);
  const capped = Math.min(exponential, ceiling);
  // Full jitter: spreads a thundering herd of mailboxes that all got 429'd.
  return Math.round(capped * policy.jitter());
}

/**
 * A counting semaphore. Providers throttle per user, so the useful unit of
 * concurrency control is the mailbox, not the process.
 */
export class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  private release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }

  get pending(): number {
    return this.queue.length;
  }

  get inFlight(): number {
    return this.active;
  }
}

const limiters = new Map<string, ConcurrencyLimiter>();

/** Default matches what Gmail and Graph tolerate from one user comfortably. */
export const DEFAULT_MAILBOX_CONCURRENCY = 5;

export function limiterFor(
  mailboxId: string,
  limit = DEFAULT_MAILBOX_CONCURRENCY,
): ConcurrencyLimiter {
  let limiter = limiters.get(mailboxId);
  if (!limiter) {
    limiter = new ConcurrencyLimiter(limit);
    limiters.set(mailboxId, limiter);
  }
  return limiter;
}

export function resetLimiters(): void {
  limiters.clear();
}

export interface ProviderRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  /** Called before every attempt, so a refreshed token is picked up on retry. */
  authorization: () => Promise<string>;
  mailboxId: string;
  retry?: Partial<RetryPolicy>;
  concurrency?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface ProviderResponse {
  status: number;
  headers: Headers;
  text: string;
}

export async function providerFetch(
  request: ProviderRequest,
): Promise<ProviderResponse> {
  const policy = { ...DEFAULT_RETRY, ...request.retry };
  const limiter = limiterFor(request.mailboxId, request.concurrency);
  const doFetch = request.fetchImpl ?? fetch;

  let lastError: ProviderError | null = null;

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    let response: Response;

    try {
      response = await limiter.run(async () => {
        const token = await request.authorization();
        return doFetch(request.url, {
          method: request.method ?? "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(request.headers ?? {}),
          },
          body: request.body ?? null,
          signal: request.signal,
        });
      });
    } catch (cause) {
      // DNS failures, socket resets, aborts.
      if (request.signal?.aborted) {
        throw new ProviderError("network", "Request aborted", { cause });
      }
      lastError = new ProviderError("network", describeCause(cause), { cause });
      if (attempt === policy.maxAttempts) throw lastError;
      await policy.sleep(backoffDelay(attempt, policy));
      continue;
    }

    const text = await response.text();

    if (response.ok) {
      return { status: response.status, headers: response.headers, text };
    }

    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    lastError = toProviderError(response.status, text, retryAfterMs);

    if (!lastError.isRetryable || attempt === policy.maxAttempts) {
      throw lastError;
    }

    await policy.sleep(
      backoffDelay(
        attempt,
        policy,
        retryAfterMs,
        lastError.code === "rate_limited",
      ),
    );
  }

  throw lastError ?? new ProviderError("unknown", "Request failed");
}

export async function providerFetchJson<T>(
  request: ProviderRequest,
): Promise<T> {
  const response = await providerFetch(request);
  if (!response.text) return undefined as T;
  try {
    return JSON.parse(response.text) as T;
  } catch (cause) {
    throw new ProviderError("unknown", "Provider returned malformed JSON", {
      status: response.status,
      cause,
    });
  }
}

/**
 * Both providers bury a machine-readable reason in the body. Surfacing it
 * matters: a 403 for "rateLimitExceeded" should back off, while a 403 for a
 * missing scope should stop and ask the user to reconnect.
 */
export function toProviderError(
  status: number,
  body: string,
  retryAfterMs: number | null,
): ProviderError {
  const parsed = safeJson(body);
  const providerCode = extractProviderCode(parsed);
  const message = extractMessage(parsed) ?? `Provider returned ${status}`;

  let code = codeForStatus(status);

  // Google reports quota exhaustion as 403, not 429.
  if (
    status === 403 &&
    providerCode &&
    /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(providerCode)
  ) {
    code = "rate_limited";
  }
  // Graph signals a stale delta token as 410, but Gmail uses 404 for a
  // history id that has aged out.
  if (
    status === 404 &&
    /history|startHistoryId/i.test(`${providerCode ?? ""} ${message}`)
  ) {
    code = "cursor_expired";
  }
  if (status === 401 || /InvalidAuthenticationToken/i.test(providerCode ?? "")) {
    code = "auth_expired";
  }
  // Gmail reports a label id that no longer exists as a 400 "labelId not
  // found", not a 404. Left as invalid_request it looks like our bug rather
  // than a folder somebody deleted, and the caller cannot recover from it.
  if (status === 400 && /label(Id)? not found|invalid label/i.test(message)) {
    code = "not_found";
  }

  return new ProviderError(code, message, {
    status,
    retryAfterMs: retryAfterMs ?? undefined,
    providerCode: providerCode ?? undefined,
  });
}

function safeJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function extractProviderCode(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== "object") return null;
  const root = parsed as Record<string, unknown>;
  const error = root.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.code === "string") return e.code;
    // Google nests the interesting reason one level down.
    const errors = e.errors;
    if (Array.isArray(errors) && errors.length > 0) {
      const first = errors[0] as Record<string, unknown>;
      if (typeof first.reason === "string") return first.reason;
    }
    if (typeof e.status === "string") return e.status;
  }
  return null;
}

function extractMessage(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== "object") return null;
  const root = parsed as Record<string, unknown>;
  const error = root.error;
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.message === "string") return e.message;
  }
  if (typeof root.error_description === "string") return root.error_description;
  return null;
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `Network request failed: ${cause.message}`;
  return "Network request failed";
}
