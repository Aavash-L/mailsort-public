import { beforeEach, describe, expect, it } from "vitest";
import { SIGNATURE_HEADER, verifySignature } from "@/lib/internal/signature";
import { decodeWire, encodeWire } from "@/lib/imap/rpc";
import { RemoteImapAdapter } from "@/lib/providers/imap-remote";
import { ProviderError } from "@/lib/providers/errors";

/**
 * The Worker's IMAP adapter is a signed RPC client. What matters: every call
 * is signed for the right direction, Dates and error codes survive the trip,
 * and the operations the poller owns are refused rather than raced.
 */

const SECRET = "x".repeat(40);
const MAILBOX = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  process.env.IMAP_SERVICE_URL = "https://imap-poller.test/";
  process.env.IMAP_SERVICE_SECRET = SECRET;
});

function fakePoller(handler: (request: { method: string; args: unknown[] }) => unknown) {
  const seen: Array<{ url: string; signed: boolean; method: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = String(init.body);
    const signed = await verifySignature({
      secret: SECRET,
      direction: "app-to-poller",
      body,
      header: (init.headers as Record<string, string>)[SIGNATURE_HEADER],
    });
    const request = decodeWire<{ method: string; args: unknown[] }>(body);
    seen.push({ url, signed, method: request.method });
    return new Response(encodeWire(handler(request)), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}

describe("RemoteImapAdapter", () => {
  it("signs each call and carries Dates across", async () => {
    const received = new Date("2026-09-18T09:00:00Z");
    const poller = fakePoller(({ args }) => {
      expect((args[0] as { since: Date }).since).toBeInstanceOf(Date);
      return {
        ok: true,
        result: {
          messages: [{ id: "7:1:INBOX", threadId: null, metadata: { receivedAt: received } }],
          nextPageToken: null,
          estimatedTotal: 1,
        },
      };
    });
    const adapter = new RemoteImapAdapter(MAILBOX, poller.fetchImpl);

    const page = await adapter.listMessages({ since: new Date("2026-09-05T00:00:00Z"), includeMetadata: true });
    expect(page.messages[0]!.metadata!.receivedAt).toEqual(received);
    expect(poller.seen).toEqual([{ url: "https://imap-poller.test/v1/rpc", signed: true, method: "listMessages" }]);
  });

  it("rebuilds ProviderErrors so the sorter reacts as it would for Gmail", async () => {
    const poller = fakePoller(() => ({
      ok: false,
      error: { code: "auth_expired", message: "Yahoo didn't accept that app password.", providerCode: "wrong_password" },
    }));
    const error = await new RemoteImapAdapter(MAILBOX, poller.fetchImpl)
      .moveOrLabel({ messageId: "7:1:INBOX", destinationFolderId: "Receipts" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.needsReauth).toBe(true);
  });

  it("treats an unreachable poller as a retryable network error", async () => {
    const adapter = new RemoteImapAdapter(MAILBOX, (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    const error = await adapter.listFolders().catch((e) => e);
    expect(error).toMatchObject({ code: "network" });
    expect(error.isRetryable).toBe(true);
  });

  it("subscribes without a network call and refuses to race the poller's cursor", async () => {
    const poller = fakePoller(() => ({ ok: true, result: null }));
    const adapter = new RemoteImapAdapter(MAILBOX, poller.fetchImpl);
    const info = await adapter.subscribe({ notificationUrl: "https://x", clientState: "s" });
    expect(info.cursor).toEqual({ kind: "imap", inbox: null, polledAt: null });
    await expect(adapter.deltaSync()).rejects.toMatchObject({ code: "invalid_request" });
    expect(poller.seen).toEqual([]);
  });

  it("says plainly when this deployment has no poller", async () => {
    delete process.env.IMAP_SERVICE_URL;
    await expect(new RemoteImapAdapter(MAILBOX).listFolders()).rejects.toThrow(/isn't available/);
  });
});
