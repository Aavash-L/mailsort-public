import { ProviderError } from "@/lib/providers/errors";
import type { ImapConnection } from "./connection";
import type { ImapSessionRunner } from "./adapter";
import { classifyLoginFailure, isCredentialFailure, isNetworkError, toProviderError, type LoginFailure } from "./errors";

/**
 * One account, one connection, one command stream at a time.
 *
 * Yahoo limits concurrent connections per account and is quick to lock out
 * an account that opens too many, so every piece of work for a mailbox —
 * a poll, a move the Worker asked for, a folder rename — queues here and
 * shares a single connection. The connection is closed after a short idle
 * period rather than held open: we poll, so an idle socket buys nothing.
 */

export interface SessionOptions {
  open: () => Promise<ImapConnection>;
  /** Close the connection after this long with nothing to do. */
  idleMs?: number;
  /** Extra attempts after a dropped connection. */
  retries?: number;
  /** Backoff before attempt n (1-based) is baseDelayMs * 2^(n-1). */
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Told about every login, so repeated credential failures can be counted. */
  onLogin?: (result: { ok: true } | { ok: false; reason: LoginFailure }) => void | Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class MailboxSession implements ImapSessionRunner {
  private connection: ImapConnection | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = 0;

  constructor(private readonly options: SessionOptions) {}

  /** True while work is queued or running. */
  get busy(): boolean {
    return this.pending > 0;
  }

  run<T>(label: string, work: (connection: ImapConnection) => Promise<T>): Promise<T> {
    this.pending++;
    const task = this.queue.then(() => this.execute(label, work));
    // The queue must survive a failed task, or one error blocks the account.
    this.queue = task.catch(() => undefined);
    return task.finally(() => {
      this.pending--;
      if (this.pending === 0) this.scheduleIdleClose();
    });
  }

  private async execute<T>(label: string, work: (connection: ImapConnection) => Promise<T>): Promise<T> {
    this.cancelIdleClose();
    const retries = this.options.retries ?? 2;
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        await (this.options.sleep ?? realSleep)(
          (this.options.baseDelayMs ?? 1000) * 2 ** (attempt - 1),
        );
      }

      let connection: ImapConnection;
      try {
        connection = await this.acquire();
      } catch (error) {
        lastError = error;
        // A bad password stays bad; retrying only brings a lockout closer.
        if ((error as { authenticationFailed?: boolean }).authenticationFailed) {
          throw toProviderError(error, label);
        }
        if (isNetworkError(error)) continue;
        throw toProviderError(error, label);
      }

      try {
        return await work(connection);
      } catch (error) {
        lastError = error;
        if (error instanceof ProviderError && !error.isRetryable) throw error;
        if (isNetworkError(error) || !connection.usable) {
          // The socket is gone; the next attempt opens a new one.
          this.discard();
          continue;
        }
        throw toProviderError(error, label);
      }
    }

    throw toProviderError(lastError, label);
  }

  private async acquire(): Promise<ImapConnection> {
    if (this.connection?.usable) return this.connection;
    this.discard();
    try {
      this.connection = await this.options.open();
      await this.options.onLogin?.({ ok: true });
      return this.connection;
    } catch (error) {
      if ((error as { authenticationFailed?: boolean }).authenticationFailed) {
        const reason = classifyLoginFailure(error);
        if (isCredentialFailure(reason)) {
          await this.options.onLogin?.({ ok: false, reason });
        }
      }
      throw error;
    }
  }

  private discard() {
    const connection = this.connection;
    this.connection = null;
    if (connection) {
      try {
        connection.close();
      } catch {
        // already closed
      }
    }
  }

  private scheduleIdleClose() {
    this.cancelIdleClose();
    const idleMs = this.options.idleMs ?? 15_000;
    this.idleTimer = setTimeout(() => void this.close(), idleMs);
    this.idleTimer.unref?.();
  }

  private cancelIdleClose() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /** Logs out politely; falls back to dropping the socket. */
  async close(): Promise<void> {
    this.cancelIdleClose();
    const connection = this.connection;
    this.connection = null;
    if (!connection) return;
    try {
      await Promise.race([connection.logout(), realSleep(5_000)]);
    } catch {
      // ignore
    } finally {
      try {
        connection.close();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Sessions by mailbox. A session is created on first use and dropped once it
 * has closed its connection, so an idle poller holds no sockets at all.
 */
export class SessionRegistry {
  private sessions = new Map<string, MailboxSession>();

  constructor(private readonly create: (mailboxId: string) => MailboxSession) {}

  get(mailboxId: string): MailboxSession {
    let session = this.sessions.get(mailboxId);
    if (!session) {
      session = this.create(mailboxId);
      this.sessions.set(mailboxId, session);
    }
    return session;
  }

  /** After a password change or a disconnect: the old login must not be reused. */
  async forget(mailboxId: string): Promise<void> {
    const session = this.sessions.get(mailboxId);
    this.sessions.delete(mailboxId);
    await session?.close();
  }

  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(all.map((s) => s.close()));
  }
}
