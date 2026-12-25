import { signBody } from "@/lib/internal/signature";
import { SIGNATURE_HEADER } from "@/lib/internal/signature";

/**
 * The poller's two calls into the Worker. Classification, billing, rules and
 * the re-auth email all live there; the poller only reports what it saw.
 */
export interface MainApp {
  /** New or newly-read inbox messages. The Worker queues them for sorting. */
  reportChanges(mailboxId: string, messageIds: string[]): Promise<void>;
  /** The app password has stopped working. The Worker pauses and emails. */
  reportNeedsReauth(mailboxId: string, reason: string): Promise<void>;
}

export class HttpMainApp implements MainApp {
  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  reportChanges(mailboxId: string, messageIds: string[]): Promise<void> {
    return this.post("/api/internal/imap/changes", { mailboxId, messageIds });
  }

  reportNeedsReauth(mailboxId: string, reason: string): Promise<void> {
    return this.post("/api/internal/imap/reauth", { mailboxId, reason });
  }

  private async post(path: string, payload: unknown): Promise<void> {
    const body = JSON.stringify(payload);
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SIGNATURE_HEADER]: await signBody({ secret: this.secret, direction: "poller-to-app", body }),
      },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`Mailsort answered ${response.status} to ${path}`);
    }
  }
}
