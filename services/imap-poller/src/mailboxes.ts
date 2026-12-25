import { ProviderError } from "@/lib/providers/errors";
import { imapPreset } from "@/lib/imap/presets";
import { ImapAdapter } from "./adapter";
import type { ImapConnection, ImapLogin, ImapServerConfig } from "./connection";
import {
  classifyLoginFailure,
  isNetworkError,
  loginFailureMessage,
  type LoginFailure,
} from "./errors";
import type { MainApp } from "./main-app";
import { MailboxSession, SessionRegistry } from "./session";
import { AUTH_FAILURE_LIMIT, type ImapStore } from "./store";

/**
 * Where a mailbox id becomes a live, credentialed adapter. The decrypted
 * password exists only inside `open`, for as long as a LOGIN takes.
 */

export type Connect = (server: ImapServerConfig, login: ImapLogin) => Promise<ImapConnection>;

export type ConnectResult =
  | { ok: true }
  | { ok: false; reason: LoginFailure | "unknown_preset" | "no_mailbox"; message: string };

export class Mailboxes {
  readonly sessions: SessionRegistry;

  constructor(
    private readonly deps: {
      store: ImapStore;
      mainApp: MainApp;
      connect: Connect;
      sessionOptions?: { idleMs?: number; sleep?: (ms: number) => Promise<void> };
      log?: (message: string, fields?: Record<string, unknown>) => void;
    },
  ) {
    this.sessions = new SessionRegistry((mailboxId) => this.createSession(mailboxId));
  }

  private createSession(mailboxId: string): MailboxSession {
    const { store, connect } = this.deps;
    return new MailboxSession({
      ...this.deps.sessionOptions,
      open: async () => {
        const credential = await store.credential(mailboxId);
        if (!credential) {
          throw new ProviderError("auth_expired", "This mailbox has no app password stored. Add one to resume sorting.");
        }
        return connect(
          { host: credential.host, port: credential.port, secure: true },
          { user: credential.username, pass: credential.password() },
        );
      },
      onLogin: (result) => this.recordLogin(mailboxId, result),
    });
  }

  /**
   * Counts refused logins. The fifth in a row tells the Worker, which marks
   * the mailbox needs_reauth, pauses sorting and emails the owner; the
   * store then stops offering it for polling.
   */
  private async recordLogin(
    mailboxId: string,
    result: { ok: true } | { ok: false; reason: LoginFailure },
  ): Promise<void> {
    let failures: number;
    try {
      failures = await this.deps.store.recordLogin(mailboxId, result.ok);
    } catch (error) {
      // Bookkeeping must never be the reason a working login is thrown away.
      this.deps.log?.("could not record login", { mailboxId, error: String(error) });
      return;
    }
    if (result.ok) return;
    this.deps.log?.("login refused", { mailboxId, reason: result.reason, failures });
    if (failures === AUTH_FAILURE_LIMIT) {
      await this.deps.mainApp
        .reportNeedsReauth(mailboxId, result.reason)
        .catch((error) =>
          this.deps.log?.("could not report needs_reauth", { mailboxId, error: String(error) }),
        );
    }
  }

  async adapter(mailboxId: string): Promise<ImapAdapter> {
    const mailbox = await this.deps.store.mailbox(mailboxId);
    if (!mailbox) throw new ProviderError("not_found", "No IMAP mailbox with that id");
    return new ImapAdapter({
      mailboxId,
      email: mailbox.email,
      session: this.sessions.get(mailboxId),
    });
  }

  /**
   * Proves an app password works, then stores it. Nothing is stored on
   * failure, and the reason comes back specific enough for the form to say
   * what to do next.
   *
   * Uses its own short connection rather than the mailbox's session: the
   * session would open with the old password.
   */
  async connect(params: {
    mailboxId: string;
    preset: string;
    email: string;
    password: string;
  }): Promise<ConnectResult> {
    const preset = imapPreset(params.preset);
    if (!preset || !preset.enabled) {
      return { ok: false, reason: "unknown_preset", message: "That mail provider isn't available yet." };
    }
    const mailbox = await this.deps.store.mailbox(params.mailboxId);
    if (!mailbox) {
      return { ok: false, reason: "no_mailbox", message: "That mailbox no longer exists." };
    }

    // Yahoo counts connections per account. Close ours before opening another.
    await this.sessions.forget(params.mailboxId);

    const server = { host: preset.host, port: preset.port, secure: preset.secure };
    let connection: ImapConnection | null = null;
    try {
      connection = await this.deps.connect(server, { user: params.email, pass: params.password });
      // A login alone is not proof: some servers accept LOGIN and then refuse
      // every mailbox command when IMAP is switched off.
      await connection.status("INBOX", { messages: true });
    } catch (error) {
      const reason = isNetworkError(error)
        ? "unreachable"
        : (error as { authenticationFailed?: boolean }).authenticationFailed
          ? classifyLoginFailure(error)
          : "imap_disabled";
      this.deps.log?.("connect refused", { mailboxId: params.mailboxId, reason });
      return { ok: false, reason, message: loginFailureMessage(reason, preset.name) };
    } finally {
      if (connection) {
        await Promise.race([connection.logout().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
        connection.close();
      }
    }

    await this.deps.store.saveCredential({
      mailboxId: params.mailboxId,
      orgId: mailbox.orgId,
      server: { preset: preset.id, host: preset.host, port: preset.port },
      username: params.email,
      password: params.password,
    });
    await this.deps.store.resetPollState(params.mailboxId);
    return { ok: true };
  }

  /** The Worker disconnected it; drop any open connection now. */
  async forget(mailboxId: string): Promise<void> {
    await this.sessions.forget(mailboxId);
  }
}
