import { ProviderError, type ProviderErrorCode } from "@/lib/providers/errors";

/**
 * The wire format between the Worker's RemoteImapAdapter and the poller.
 *
 * The Worker cannot hold an IMAP connection, so every MailAdapter call on an
 * IMAP mailbox becomes one signed POST. Dates survive the trip tagged, and a
 * ProviderError keeps its code, so callers above the adapter cannot tell the
 * mailbox is on the far side of a network hop.
 */

/** The only methods the poller will run on the Worker's behalf. */
export const RPC_METHODS = [
  "getProfile",
  "listMessages",
  "getMessageMetadata",
  "listFolders",
  "createFolder",
  "renameFolder",
  "deleteFolder",
  "moveOrLabel",
  "restoreMessage",
] as const;

export type RpcMethod = (typeof RPC_METHODS)[number];

export function isRpcMethod(value: unknown): value is RpcMethod {
  return typeof value === "string" && (RPC_METHODS as readonly string[]).includes(value);
}

export interface RpcRequest {
  mailboxId: string;
  method: RpcMethod;
  args: unknown[];
}

export type RpcResponse =
  | { ok: true; result: unknown }
  | {
      ok: false;
      error: {
        code: ProviderErrorCode;
        message: string;
        providerCode?: string;
        retryAfterMs?: number;
      };
    };

const DATE_TAG = "$date";

/** JSON with Dates preserved. Date#toJSON runs before a replacer, hence `this`. */
export function encodeWire(value: unknown): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, key, v) {
    const original = this[key];
    if (original instanceof Date) return { [DATE_TAG]: original.toISOString() };
    return v;
  });
}

export function decodeWire<T = unknown>(text: string): T {
  return JSON.parse(text, (_key, value) => {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      typeof value[DATE_TAG] === "string"
    ) {
      return new Date(value[DATE_TAG]);
    }
    return value;
  }) as T;
}

export function errorToWire(error: unknown): Extract<RpcResponse, { ok: false }> {
  if (error instanceof ProviderError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        providerCode: error.options.providerCode,
        retryAfterMs: error.retryAfterMs,
      },
    };
  }
  // Anything unexpected is described generically: a raw IMAP error can echo
  // server text, and this travels back to a Worker that logs it.
  return { ok: false, error: { code: "unknown", message: "The mail service hit an unexpected error" } };
}

export function errorFromWire(wire: Extract<RpcResponse, { ok: false }>["error"]): ProviderError {
  return new ProviderError(wire.code, wire.message, {
    providerCode: wire.providerCode,
    retryAfterMs: wire.retryAfterMs,
  });
}
