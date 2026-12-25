import { describe, expect, it } from "vitest";
import {
  GMAIL_COST,
  GMAIL_UNITS_PER_SECOND,
  QuotaBucket,
} from "@/lib/providers/quota";
import { DEFAULT_RETRY, backoffDelay } from "@/lib/providers/http";

/**
 * Gmail meters by quota unit, not by request. This is what stops a fifty
 * message batch spending an entire second's allowance in one call.
 */

function controllable(unitsPerSecond: number) {
  let clock = 0;
  const slept: number[] = [];
  const bucket = new QuotaBucket(
    unitsPerSecond,
    () => clock,
    async (ms) => {
      slept.push(ms);
      clock += ms;
    },
  );
  return { bucket, slept, advance: (ms: number) => (clock += ms) };
}

describe("QuotaBucket", () => {
  it("spends from a full bucket without waiting", async () => {
    const { bucket, slept } = controllable(180);
    await bucket.take(100);
    expect(slept).toEqual([]);
    expect(bucket.available).toBeCloseTo(80, 5);
  });

  it("waits when the budget is spent", async () => {
    const { bucket, slept } = controllable(180);
    await bucket.take(180);
    await bucket.take(90);
    expect(slept.length).toBeGreaterThan(0);
    expect(slept[0]).toBeGreaterThan(0);
  });

  it("refills over time", async () => {
    const { bucket, advance } = controllable(180);
    await bucket.take(180);
    expect(bucket.available).toBeCloseTo(0, 5);
    advance(500);
    expect(bucket.available).toBeCloseTo(90, 5);
  });

  it("never accumulates more than one second of budget", async () => {
    const { bucket, advance } = controllable(180);
    advance(10_000);
    expect(bucket.available).toBe(180);
  });

  /** A request bigger than the bucket must not wait forever. */
  it("lets an oversized request through rather than deadlocking", async () => {
    const { bucket } = controllable(180);
    await expect(bucket.take(10_000)).resolves.toBeUndefined();
  });

  it("paces a realistic scan instead of bursting it", async () => {
    const { bucket, slept } = controllable(GMAIL_UNITS_PER_SECOND);

    // Ten pages of 25-message batches, as the scan actually issues them.
    for (let i = 0; i < 10; i++) {
      await bucket.take(GMAIL_COST.messagesList);
      await bucket.take(GMAIL_COST.messagesGet * 25);
    }

    const total = slept.reduce((sum, ms) => sum + ms, 0);
    // 10 x 130 units against 180/s must take more than half a second of
    // real pacing; bursting it is exactly what earns a 403.
    expect(total).toBeGreaterThan(500);
  });

  it("stays under Gmail's documented ceiling", () => {
    // The published limit is 250 units per user per second, and it is a
    // moving average shared with live sorting.
    expect(GMAIL_UNITS_PER_SECOND).toBeLessThan(250);
  });

  it("prices a batch below a full second's allowance", () => {
    // 25 messages x 5 units, the adapter's batch size.
    expect(GMAIL_COST.messagesGet * 25).toBeLessThan(GMAIL_UNITS_PER_SECOND);
  });
});

describe("throttled backoff", () => {
  const policy = { ...DEFAULT_RETRY, jitter: () => 1 };

  /**
   * Google meters per minute as well as per second, so a 30s ceiling can burn
   * four retries inside a window that has not reset.
   */
  it("waits far longer for throttling than for a server error", () => {
    const throttled = backoffDelay(4, policy, null, true);
    const serverError = backoffDelay(4, policy, null, false);
    expect(throttled).toBeGreaterThan(serverError);
  });

  it("starts throttled retries at seconds, not milliseconds", () => {
    expect(backoffDelay(1, policy, null, true)).toBeGreaterThanOrEqual(2_000);
    expect(backoffDelay(1, policy, null, false)).toBe(500);
  });

  it("can wait out a full quota minute", () => {
    expect(policy.rateLimitMaxDelayMs).toBeGreaterThan(60_000);
    expect(backoffDelay(20, policy, null, true)).toBe(policy.rateLimitMaxDelayMs);
  });

  it("still prefers the provider's own Retry-After", () => {
    expect(backoffDelay(3, policy, 4_000, true)).toBe(4_000);
  });
});
