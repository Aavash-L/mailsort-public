/**
 * Gmail meters by *quota unit*, not by request: messages.list costs 5 units
 * and every messages.get inside a batch costs 5 more, against a limit of 250
 * units per user per second. A fifty-message batch therefore spends the whole
 * second's allowance in one call, and firing two of those back to back gets a
 * 403 no amount of retrying fixes quickly.
 *
 * A token bucket spends the budget evenly instead. Sized per mailbox, because
 * that is the unit the provider meters.
 */
export class QuotaBucket {
  private tokens: number;
  private lastRefill: number;

  constructor(
    private readonly unitsPerSecond: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.tokens = unitsPerSecond;
    this.lastRefill = now();
  }

  /** Waits until `units` are available, then spends them. */
  async take(units: number): Promise<void> {
    // A request larger than the whole bucket would wait forever; let it
    // through and let the retry path deal with the provider's answer.
    const wanted = Math.min(units, this.unitsPerSecond);

    for (;;) {
      this.refill();
      if (this.tokens >= wanted) {
        this.tokens -= wanted;
        return;
      }
      const shortfall = wanted - this.tokens;
      await this.sleep(Math.ceil((shortfall / this.unitsPerSecond) * 1000));
    }
  }

  private refill(): void {
    const now = this.now();
    const elapsed = (now - this.lastRefill) / 1000;
    if (elapsed <= 0) return;
    this.tokens = Math.min(
      this.unitsPerSecond,
      this.tokens + elapsed * this.unitsPerSecond,
    );
    this.lastRefill = now;
  }

  /** Test seam. */
  get available(): number {
    this.refill();
    return this.tokens;
  }
}

/**
 * Deliberately under Gmail's documented 250: the limit is a moving average and
 * other traffic for the same user — a webhook-driven sort while a backfill
 * runs — draws on the same budget.
 */
export const GMAIL_UNITS_PER_SECOND = 180;

/** Published costs for the calls the Gmail adapter makes. */
export const GMAIL_COST = {
  messagesList: 5,
  messagesGet: 5,
  labelsList: 1,
  labelsCreate: 5,
  messagesModify: 5,
  history: 2,
  watch: 100,
  profile: 1,
} as const;

const buckets = new Map<string, QuotaBucket>();

export function bucketFor(
  mailboxId: string,
  unitsPerSecond = GMAIL_UNITS_PER_SECOND,
): QuotaBucket {
  let bucket = buckets.get(mailboxId);
  if (!bucket) {
    bucket = new QuotaBucket(unitsPerSecond);
    buckets.set(mailboxId, bucket);
  }
  return bucket;
}

export function resetBuckets(): void {
  buckets.clear();
}
