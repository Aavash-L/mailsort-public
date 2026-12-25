import http from "node:http";
import { z } from "zod";
import { SIGNATURE_HEADER, verifySignature } from "@/lib/internal/signature";
import { decodeWire, encodeWire, errorToWire, isRpcMethod, type RpcResponse } from "@/lib/imap/rpc";
import type { MailAdapter } from "@/lib/providers/types";
import type { ConnectResult } from "./mailboxes";

/**
 * The poller's HTTP face. Every route but /healthz requires a body signed by
 * the Worker. Bodies are small JSON; anything else is refused before parsing.
 *
 * Nothing here logs a request body: /v1/connect carries a password.
 */

const MAX_BODY_BYTES = 256 * 1024;

export interface ServerDeps {
  secret: string;
  adapterFor: (mailboxId: string) => Promise<MailAdapter>;
  connect: (params: { mailboxId: string; preset: string; email: string; password: string }) => Promise<ConnectResult>;
  forget: (mailboxId: string) => Promise<void>;
  health: () => Record<string, unknown>;
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

const uuid = z.string().uuid();

const connectBody = z.object({
  mailboxId: uuid,
  preset: z.string().min(1).max(40),
  email: z.string().email().max(320),
  // Yahoo's are 16 letters; leave room for other providers' formats.
  password: z.string().min(1).max(256),
});

const rpcBody = z.object({
  mailboxId: uuid,
  method: z.string(),
  args: z.array(z.unknown()).max(10),
});

const forgetBody = z.object({ mailboxId: uuid });

export function createServer(deps: ServerDeps): http.Server {
  const server = http.createServer(async (req, res) => {
    const send = (status: number, payload: unknown) => {
      const body = encodeWire(payload);
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(body);
    };

    try {
      if (req.method === "GET" && req.url === "/healthz") return send(200, { ok: true, ...deps.health() });
      if (req.method !== "POST") return send(404, { error: "not found" });

      const body = await readBody(req);
      if (body === null) return send(413, { error: "too large" });

      const signed = await verifySignature({
        secret: deps.secret,
        direction: "app-to-poller",
        body,
        header: req.headers[SIGNATURE_HEADER] as string | undefined,
      });
      if (!signed) return send(401, { error: "bad signature" });

      if (req.url === "/v1/connect") {
        const parsed = connectBody.safeParse(JSON.parse(body));
        if (!parsed.success) return send(400, { error: "bad request" });
        return send(200, await deps.connect(parsed.data));
      }

      if (req.url === "/v1/forget") {
        const parsed = forgetBody.safeParse(JSON.parse(body));
        if (!parsed.success) return send(400, { error: "bad request" });
        await deps.forget(parsed.data.mailboxId);
        return send(200, { ok: true });
      }

      if (req.url === "/v1/rpc") {
        const parsed = rpcBody.safeParse(decodeWire(body));
        if (!parsed.success || !isRpcMethod(parsed.data.method)) return send(400, { error: "bad request" });
        const { mailboxId, method, args } = parsed.data;
        let response: RpcResponse;
        try {
          const adapter = await deps.adapterFor(mailboxId);
          const fn = adapter[method] as (...a: unknown[]) => Promise<unknown>;
          response = { ok: true, result: await fn.apply(adapter, args) };
        } catch (error) {
          response = errorToWire(error);
          deps.log?.("rpc failed", { mailboxId, method, code: response.error.code });
        }
        return send(200, response);
      }

      return send(404, { error: "not found" });
    } catch (error) {
      deps.log?.("request failed", { url: req.url, error: error instanceof Error ? error.name : "unknown" });
      if (!res.headersSent) send(500, { error: "internal error" });
    }
  });

  // A slow client must not hold a socket open indefinitely.
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  return server;
}

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      req.resume();
      return resolve(null);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
