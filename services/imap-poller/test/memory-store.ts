import type { ImapCursor } from "@/lib/providers/types";
import { AUTH_FAILURE_LIMIT, type ImapServerRecord, type MailboxRecord, type PollableMailbox, type StoredCredential } from "../src/store";

/** ImapStore's contract in memory, for tests about behaviour rather than SQL. */
export class MemoryStore {
  mailboxes = new Map<string, MailboxRecord & { sortEnabled: boolean }>();
  credentials = new Map<string, { server: ImapServerRecord; username: string; password: string; failures: number }>();
  cursors = new Map<string, ImapCursor>();
  leases = new Map<string, { holder: string; until: number }>();
  pollFailures = new Map<string, number>();
  now = () => Date.now();

  addMailbox(id: string, options: { password?: string; email?: string } = {}) {
    const email = options.email ?? `${id}@yahoo.com`;
    this.mailboxes.set(id, { id, orgId: "org", email, status: "active", sortEnabled: true });
    if (options.password !== undefined) {
      this.credentials.set(id, {
        server: { preset: "yahoo", host: "imap.mail.yahoo.com", port: 993 },
        username: email,
        password: options.password,
        failures: 0,
      });
    }
  }

  async mailbox(id: string) {
    return this.mailboxes.get(id) ?? null;
  }

  async saveCredential(p: { mailboxId: string; server: ImapServerRecord; username: string; password: string }) {
    this.credentials.set(p.mailboxId, { server: p.server, username: p.username, password: p.password, failures: 0 });
  }

  async credential(id: string): Promise<StoredCredential | null> {
    const c = this.credentials.get(id);
    if (!c) return null;
    return { mailboxId: id, orgId: "org", ...c.server, username: c.username, password: () => c.password };
  }

  async recordLogin(id: string, ok: boolean) {
    const c = this.credentials.get(id);
    if (!c) return 0;
    c.failures = ok ? 0 : c.failures + 1;
    return c.failures;
  }

  async pollable(): Promise<PollableMailbox[]> {
    return [...this.mailboxes.values()]
      .filter((m) => m.status === "active" && m.sortEnabled)
      .filter((m) => (this.credentials.get(m.id)?.failures ?? AUTH_FAILURE_LIMIT) < AUTH_FAILURE_LIMIT)
      .map((m) => ({ id: m.id, orgId: m.orgId }));
  }

  async claimLease(id: string, _org: string, holder: string, ttl: number) {
    const lease = this.leases.get(id);
    if (lease && lease.until > this.now() && lease.holder !== holder) return false;
    this.leases.set(id, { holder, until: this.now() + ttl });
    return true;
  }

  async releaseLease(id: string, holder: string) {
    if (this.leases.get(id)?.holder === holder) this.leases.delete(id);
  }

  async cursor(id: string): Promise<ImapCursor> {
    return this.cursors.get(id) ?? { kind: "imap", inbox: null, polledAt: null };
  }

  async recordPoll(id: string, outcome: { ok: true; cursor: ImapCursor } | { ok: false; error: string }) {
    if (outcome.ok) {
      this.cursors.set(id, outcome.cursor);
      this.pollFailures.set(id, 0);
      return 0;
    }
    const n = (this.pollFailures.get(id) ?? 0) + 1;
    this.pollFailures.set(id, n);
    return n;
  }

  async resetPollState(id: string) {
    this.pollFailures.set(id, 0);
  }
}
