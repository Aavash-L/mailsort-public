import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { SIGNATURE_HEADER, signBody } from "@/lib/internal/signature";
import { decodeWire, encodeWire, errorFromWire, type RpcResponse } from "@/lib/imap/rpc";
import { ProviderError } from "@/lib/providers/errors";
import type { MailAdapter } from "@/lib/providers/types";
import { createServer } from "../src/server";

const SECRET = "s".repeat(40);
const MAILBOX = "11111111-1111-4111-8111-111111111111";

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(adapter: Partial<MailAdapter>, extra: { connect?: () => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const server = createServer({
    secret: SECRET,
    adapterFor: async () => adapter as MailAdapter,
    connect: (extra.connect ?? (async () => ({ ok: true }))) as never,
    forget: async (id) => void calls.push(`forget:${id}`),
    health: () => ({ polling: 0 }),
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const post = async (path: string, payload: unknown, opts: { sign?: boolean; direction?: "app-to-poller" | "poller-to-app" } = {}) => {
    const body = encodeWire(payload);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.sign !== false) {
      headers[SIGNATURE_HEADER] = await signBody({ secret: SECRET, direction: opts.direction ?? "app-to-poller", body });
    }
    const response = await fetch(`${base}${path}`, { method: "POST", headers, body });
    return { status: response.status, body: decodeWire<unknown>(await response.text()) };
  };
  return { base, post, calls };
}

describe("imap-poller HTTP", () => {
  it("answers health checks without a signature", async () => {
    const { base } = await start({});
    const response = await fetch(`${base}/healthz`);
    expect(response.status).toBe(200);
  });

  it("refuses unsigned requests, and requests signed for the other direction", async () => {
    const { post } = await start({ listFolders: async () => [] });
    const rpc = { mailboxId: MAILBOX, method: "listFolders", args: [] };
    expect((await post("/v1/rpc", rpc, { sign: false })).status).toBe(401);
    // A request the poller itself sent to the Worker cannot be bounced back.
    expect((await post("/v1/rpc", rpc, { direction: "poller-to-app" })).status).toBe(401);
    expect((await post("/v1/rpc", rpc)).status).toBe(200);
  });

  it("runs only allow-listed adapter methods", async () => {
    const { post } = await start({ deltaSync: async () => ({}) as never });
    for (const method of ["deltaSync", "subscribe", "constructor", "__proto__"]) {
      expect((await post("/v1/rpc", { mailboxId: MAILBOX, method, args: [] })).status).toBe(400);
    }
  });

  it("carries Dates both ways and ProviderErrors with their code", async () => {
    let seenSince: unknown;
    const received = new Date("2026-09-18T08:30:00Z");
    const { post } = await start({
      listMessages: async (options) => {
        seenSince = options?.since;
        return {
          messages: [{ id: "1:1:INBOX", threadId: null, metadata: { receivedAt: received } as never }],
          nextPageToken: null,
          estimatedTotal: 1,
        };
      },
      moveOrLabel: async () => {
        throw new ProviderError("auth_expired", "Yahoo didn't accept that app password.", { providerCode: "wrong_password" });
      },
    });

    const since = new Date("2026-09-05T00:00:00Z");
    const listed = await post("/v1/rpc", { mailboxId: MAILBOX, method: "listMessages", args: [{ since }] });
    expect(seenSince).toEqual(since);
    const result = (listed.body as Extract<RpcResponse, { ok: true }>).result as {
      messages: Array<{ metadata: { receivedAt: Date } }>;
    };
    expect(result.messages[0]!.metadata.receivedAt).toEqual(received);

    const moved = await post("/v1/rpc", { mailboxId: MAILBOX, method: "moveOrLabel", args: [{}] });
    const error = errorFromWire((moved.body as Extract<RpcResponse, { ok: false }>).error);
    expect(error.code).toBe("auth_expired");
    expect(error.needsReauth).toBe(true);
    expect(error.options.providerCode).toBe("wrong_password");
  });

  it("does not echo unexpected errors, which may carry server text", async () => {
    const { post } = await start({
      listFolders: async () => {
        throw new Error("BAD [PARSE] near 'Subject: private matter'");
      },
    });
    const response = await post("/v1/rpc", { mailboxId: MAILBOX, method: "listFolders", args: [] });
    expect(JSON.stringify(response.body)).not.toContain("private matter");
  });

  it("validates connect bodies and forgets on request", async () => {
    const { post, calls } = await start({});
    expect((await post("/v1/connect", { mailboxId: MAILBOX, preset: "yahoo", email: "not-an-email", password: "x" })).status).toBe(400);
    expect((await post("/v1/connect", { mailboxId: MAILBOX, preset: "yahoo", email: "me@yahoo.com", password: "p" })).body).toEqual({ ok: true });
    await post("/v1/forget", { mailboxId: MAILBOX });
    expect(calls).toEqual([`forget:${MAILBOX}`]);
  });

  it("refuses oversized bodies before reading them", async () => {
    const { post } = await start({});
    const response = await post("/v1/rpc", { mailboxId: MAILBOX, method: "listFolders", args: ["x".repeat(300 * 1024)] });
    expect(response.status).toBe(413);
  });
});
