import { describe, expect, it, vi } from "vitest";
import {
  ConcurrencyLimiter,
  backoffDelay,
  providerFetch,
  toProviderError,
  resetLimiters,
  DEFAULT_RETRY,
  type RetryPolicy,
} from "@/lib/providers/http";
import { ProviderError, parseRetryAfter } from "@/lib/providers/errors";

const policy: RetryPolicy = {
  ...DEFAULT_RETRY,
  maxAttempts: 4,
  baseDelayMs: 100,
  sleep: async () => {},
  jitter: () => 1, // deterministic: full backoff, no randomness
};

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function makeRequest(fetchImpl: typeof fetch, overrides = {}) {
  return {
    url: "https://api.example.com/thing",
    authorization: async () => "token-1",
    mailboxId: `mb-${Math.random()}`,
    fetchImpl,
    retry: policy,
    ...overrides,
  };
}

describe("backoffDelay", () => {
  it("grows exponentially", () => {
    expect(backoffDelay(1, policy)).toBe(100);
    expect(backoffDelay(2, policy)).toBe(200);
    expect(backoffDelay(3, policy)).toBe(400);
    expect(backoffDelay(4, policy)).toBe(800);
  });

  it("is capped", () => {
    expect(backoffDelay(20, policy)).toBe(policy.maxDelayMs);
  });

  it("prefers the provider's Retry-After over our own guess", () => {
    expect(backoffDelay(1, policy, 5_000)).toBe(5_000);
  });

  it("still caps a hostile Retry-After", () => {
    expect(backoffDelay(1, policy, 10 * 60 * 1000)).toBe(policy.maxDelayMs);
  });

  it("applies jitter so mailboxes do not retry in lockstep", () => {
    const jittered = { ...policy, jitter: () => 0.5 };
    expect(backoffDelay(3, jittered)).toBe(200);
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds", () => expect(parseRetryAfter("30")).toBe(30_000));
  it("reads an HTTP date", () => {
    const future = new Date(Date.now() + 20_000).toUTCString();
    const parsed = parseRetryAfter(future)!;
    expect(parsed).toBeGreaterThan(15_000);
    expect(parsed).toBeLessThanOrEqual(21_000);
  });
  it("never returns a negative wait for a past date", () => {
    expect(parseRetryAfter(new Date(Date.now() - 60_000).toUTCString())).toBe(0);
  });
  it("ignores nonsense", () => expect(parseRetryAfter("soon")).toBeNull());
  it("ignores absence", () => expect(parseRetryAfter(null)).toBeNull());
});

describe("toProviderError", () => {
  it("treats a Google 403 rateLimitExceeded as throttling, not a scope problem", () => {
    const error = toProviderError(
      403,
      JSON.stringify({
        error: { code: 403, message: "Rate Limit Exceeded", errors: [{ reason: "rateLimitExceeded" }] },
      }),
      null,
    );
    expect(error.code).toBe("rate_limited");
    expect(error.isRetryable).toBe(true);
  });

  it("keeps a genuine 403 non-retryable", () => {
    const error = toProviderError(
      403,
      JSON.stringify({ error: { code: 403, message: "Insufficient Permission" } }),
      null,
    );
    expect(error.code).toBe("forbidden");
    expect(error.isRetryable).toBe(false);
  });

  /**
   * Gmail answers a label that has been deleted with a 400, not a 404. Read
   * as invalid_request it looks like our bug and the caller cannot act on
   * it; as not_found the sorter knows to resolve the folder again.
   */
  it("reads a deleted Gmail label as a missing folder", () => {
    const error = toProviderError(
      400,
      JSON.stringify({ error: { code: 400, message: "labelId not found" } }),
      null,
    );
    expect(error.code).toBe("not_found");
    expect(error.isRetryable).toBe(false);
  });

  it("leaves a genuinely malformed request as invalid", () => {
    const error = toProviderError(
      400,
      JSON.stringify({ error: { code: 400, message: "Invalid query" } }),
      null,
    );
    expect(error.code).toBe("invalid_request");
  });

  it("recognises an aged-out Gmail history id as an expired cursor", () => {
    const error = toProviderError(
      404,
      JSON.stringify({ error: { message: "Invalid startHistoryId" } }),
      null,
    );
    expect(error.code).toBe("cursor_expired");
  });

  it("maps a Graph 410 to an expired cursor", () => {
    expect(toProviderError(410, "{}", null).code).toBe("cursor_expired");
  });

  it("maps a Graph auth failure to re-auth", () => {
    const error = toProviderError(
      401,
      JSON.stringify({ error: { code: "InvalidAuthenticationToken", message: "expired" } }),
      null,
    );
    expect(error.code).toBe("auth_expired");
    expect(error.needsReauth).toBe(true);
  });

  it("carries Retry-After through", () => {
    expect(toProviderError(429, "{}", 4_000).retryAfterMs).toBe(4_000);
  });

  it("survives a non-JSON error body", () => {
    const error = toProviderError(502, "<html>bad gateway</html>", null);
    expect(error.code).toBe("server_error");
    expect(error.isRetryable).toBe(true);
  });
});

describe("providerFetch", () => {
  it("returns the body on success", async () => {
    const fetchImpl = vi.fn(async () => json(200, { ok: true }));
    const result = await providerFetch(makeRequest(fetchImpl as unknown as typeof fetch));
    expect(JSON.parse(result.text)).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("sends the bearer token", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => json(200, {}));
    await providerFetch(makeRequest(fetchImpl as unknown as typeof fetch));
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-1");
  });

  it("retries a 429 and succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(429, { error: { message: "slow down" } }, { "retry-after": "0" }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    const result = await providerFetch(makeRequest(fetchImpl as unknown as typeof fetch));
    expect(result.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries 5xx up to the attempt limit and then gives up", async () => {
    const fetchImpl = vi.fn(async () => json(503, { error: { message: "down" } }));
    await expect(
      providerFetch(makeRequest(fetchImpl as unknown as typeof fetch)),
    ).rejects.toMatchObject({ code: "server_error" });
    expect(fetchImpl).toHaveBeenCalledTimes(policy.maxAttempts);
  });

  it("does not retry a 400 — retrying a bad request just wastes quota", async () => {
    const fetchImpl = vi.fn(async () => json(400, { error: { message: "nope" } }));
    await expect(
      providerFetch(makeRequest(fetchImpl as unknown as typeof fetch)),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("does not retry a 401 — the token will not fix itself mid-loop", async () => {
    const fetchImpl = vi.fn(async () => json(401, { error: { message: "expired" } }));
    await expect(
      providerFetch(makeRequest(fetchImpl as unknown as typeof fetch)),
    ).rejects.toMatchObject({ code: "auth_expired" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("re-reads the token on each attempt, so a refresh mid-retry is picked up", async () => {
    const tokens = ["stale", "fresh"];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(503, {}))
      .mockResolvedValueOnce(json(200, {}));
    await providerFetch(
      makeRequest(fetchImpl as unknown as typeof fetch, {
        authorization: async () => tokens.shift() ?? "fresh",
      }),
    );
    const second = fetchImpl.mock.calls[1]![1] as RequestInit;
    expect((second.headers as Record<string, string>).Authorization).toBe("Bearer fresh");
  });

  it("retries a network failure", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(json(200, { ok: true }));
    const result = await providerFetch(makeRequest(fetchImpl as unknown as typeof fetch));
    expect(result.status).toBe(200);
  });

  it("gives up on a network failure that never clears", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(
      providerFetch(makeRequest(fetchImpl as unknown as typeof fetch)),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(fetchImpl).toHaveBeenCalledTimes(policy.maxAttempts);
  });
});

describe("ConcurrencyLimiter", () => {
  it("never exceeds its limit", async () => {
    resetLimiters();
    const limiter = new ConcurrencyLimiter(3);
    let active = 0;
    let peak = 0;

    await Promise.all(
      Array.from({ length: 20 }, () =>
        limiter.run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 1));
          active--;
        }),
      ),
    );

    expect(peak).toBeLessThanOrEqual(3);
    expect(limiter.inFlight).toBe(0);
  });

  it("releases its slot when a task throws", async () => {
    const limiter = new ConcurrencyLimiter(1);
    await expect(
      limiter.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    // A leaked slot would deadlock this second call.
    await expect(limiter.run(async () => "fine")).resolves.toBe("fine");
    expect(limiter.inFlight).toBe(0);
  });

  it("runs queued work in order", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3].map((n) => limiter.run(async () => void order.push(n))),
    );
    expect(order).toEqual([1, 2, 3]);
  });
});
