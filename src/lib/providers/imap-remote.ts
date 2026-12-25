import { callImapService } from "@/lib/imap/service";
import {
  decodeWire,
  encodeWire,
  errorFromWire,
  type RpcMethod,
  type RpcResponse,
} from "@/lib/imap/rpc";
import { ProviderError } from "./errors";
import type {
  DeltaResult,
  ListMessagesOptions,
  ListMessagesResult,
  MailAdapter,
  MailboxProfile,
  MessageMetadata,
  MetadataOptions,
  MoveOrLabelParams,
  MoveResult,
  ProviderFolder,
  RestoreParams,
  RestoreResult,
  SubscribeParams,
  SubscriptionInfo,
} from "./types";

/**
 * An IMAP mailbox as seen from the Worker.
 *
 * The real ImapAdapter runs in services/imap-poller, which can hold a TCP
 * connection; this forwards each call to it. Callers above — the sorter,
 * onboarding, undo, folder edits — get an ordinary MailAdapter and never
 * learn the mailbox is one network hop away.
 *
 * Push and delta are the exceptions. The poller *is* the subscription, and
 * it owns the cursor; a second writer from here would race it.
 */
export class RemoteImapAdapter implements MailAdapter {
  readonly provider = "imap" as const;

  constructor(
    readonly mailboxId: string,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  private async call<T>(method: RpcMethod, ...args: unknown[]): Promise<T> {
    const text = await callImapService(
      "/v1/rpc",
      encodeWire({ mailboxId: this.mailboxId, method, args }),
      { fetchImpl: this.fetchImpl },
    );
    const response = decodeWire<RpcResponse>(text);
    if (!response.ok) throw errorFromWire(response.error);
    return response.result as T;
  }

  getProfile(): Promise<MailboxProfile> {
    return this.call("getProfile");
  }

  listMessages(options?: ListMessagesOptions): Promise<ListMessagesResult> {
    return this.call("listMessages", options ?? {});
  }

  getMessageMetadata(messageIds: string[], options?: MetadataOptions): Promise<MessageMetadata[]> {
    if (messageIds.length === 0) return Promise.resolve([]);
    return this.call("getMessageMetadata", messageIds, options ?? {});
  }

  listFolders(): Promise<ProviderFolder[]> {
    return this.call("listFolders");
  }

  createFolder(path: string): Promise<ProviderFolder> {
    return this.call("createFolder", path);
  }

  renameFolder(folderId: string, newPath: string): Promise<ProviderFolder> {
    return this.call("renameFolder", folderId, newPath);
  }

  deleteFolder(folderId: string): Promise<void> {
    return this.call("deleteFolder", folderId);
  }

  moveOrLabel(params: MoveOrLabelParams): Promise<MoveResult> {
    return this.call("moveOrLabel", params);
  }

  restoreMessage(params: RestoreParams): Promise<RestoreResult> {
    return this.call("restoreMessage", params);
  }

  /** No push for IMAP: the poller watches the inbox instead. */
  async subscribe(params: SubscribeParams): Promise<SubscriptionInfo> {
    return {
      subscriptionId: null,
      resource: "INBOX",
      clientState: params.clientState,
      expiresAt: null,
      cursor: { kind: "imap", inbox: null, polledAt: null },
    };
  }

  async renewSubscription(subscription: SubscriptionInfo): Promise<SubscriptionInfo> {
    return subscription;
  }

  async deltaSync(): Promise<DeltaResult> {
    throw new ProviderError(
      "invalid_request",
      "IMAP mailboxes are polled by services/imap-poller, which owns their cursor",
    );
  }
}
