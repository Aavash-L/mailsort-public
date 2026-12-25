import type { ImapCursor } from "@/lib/providers/types";
import type { EncryptedSecret, KeyRing } from "./crypto";

/**
 * Everything the poller keeps in Postgres, over one role (mailsort_imap)
 * that can read IMAP mailboxes' status, its own two tables, and nothing else.
 *
 * Plain SQL over a `query` function, which both node-postgres and PGlite
 * provide — the tests run these exact statements against real Postgres.
 */

export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

export interface ImapServerRecord {
  preset: string;
  host: string;
  port: number;
}

export interface StoredCredential extends ImapServerRecord {
  mailboxId: string;
  orgId: string;
  username: string;
  /** Decrypted only at the moment a connection is opened. */
  password: () => string;
}

export interface PollableMailbox {
  id: string;
  orgId: string;
}

export interface MailboxRecord {
  id: string;
  orgId: string;
  email: string;
  status: string;
}

/** Five refused logins in a row and we stop and ask the person. */
export const AUTH_FAILURE_LIMIT = 5;

export class ImapStore {
  constructor(
    private readonly db: Queryable,
    private readonly keys: KeyRing,
  ) {}

  async mailbox(mailboxId: string): Promise<MailboxRecord | null> {
    const { rows } = await this.db.query<{ id: string; org_id: string; email_address: string; status: string }>(
      `select id, org_id, email_address, status from public.mailboxes
        where id = $1 and provider = 'imap'`,
      [mailboxId],
    );
    const row = rows[0];
    return row ? { id: row.id, orgId: row.org_id, email: row.email_address, status: row.status } : null;
  }

  async saveCredential(params: {
    mailboxId: string;
    orgId: string;
    server: ImapServerRecord;
    username: string;
    password: string;
  }): Promise<void> {
    const secret = this.keys.encrypt(params.password, params.mailboxId);
    await this.db.query(
      `insert into public.imap_credentials
         (org_id, mailbox_id, preset, host, port, username,
          password_ciphertext, password_iv, password_tag, key_version,
          auth_failure_count, last_auth_failure_at, last_login_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, null, now())
       on conflict (mailbox_id) do update set
         preset = excluded.preset,
         host = excluded.host,
         port = excluded.port,
         username = excluded.username,
         password_ciphertext = excluded.password_ciphertext,
         password_iv = excluded.password_iv,
         password_tag = excluded.password_tag,
         key_version = excluded.key_version,
         auth_failure_count = 0,
         last_auth_failure_at = null,
         last_login_at = now()`,
      [
        params.orgId,
        params.mailboxId,
        params.server.preset,
        params.server.host,
        params.server.port,
        params.username,
        secret.ciphertext,
        secret.iv,
        secret.tag,
        secret.keyVersion,
      ],
    );
  }

  async credential(mailboxId: string): Promise<StoredCredential | null> {
    const { rows } = await this.db.query<{
      mailbox_id: string;
      org_id: string;
      preset: string;
      host: string;
      port: number;
      username: string;
      password_ciphertext: Uint8Array;
      password_iv: Uint8Array;
      password_tag: Uint8Array;
      key_version: number;
    }>(
      `select mailbox_id, org_id, preset, host, port, username,
              password_ciphertext, password_iv, password_tag, key_version
         from public.imap_credentials where mailbox_id = $1`,
      [mailboxId],
    );
    const row = rows[0];
    if (!row) return null;

    const secret: EncryptedSecret = {
      ciphertext: Buffer.from(row.password_ciphertext),
      iv: Buffer.from(row.password_iv),
      tag: Buffer.from(row.password_tag),
      keyVersion: row.key_version,
    };
    return {
      mailboxId: row.mailbox_id,
      orgId: row.org_id,
      preset: row.preset,
      host: row.host,
      port: row.port,
      username: row.username,
      password: () => this.keys.decrypt(secret, mailboxId),
    };
  }

  /** Returns the consecutive failure count after this login. */
  async recordLogin(mailboxId: string, ok: boolean): Promise<number> {
    const { rows } = ok
      ? await this.db.query<{ auth_failure_count: number }>(
          `update public.imap_credentials
              set auth_failure_count = 0, last_login_at = now()
            where mailbox_id = $1
          returning auth_failure_count`,
          [mailboxId],
        )
      : await this.db.query<{ auth_failure_count: number }>(
          `update public.imap_credentials
              set auth_failure_count = auth_failure_count + 1, last_auth_failure_at = now()
            where mailbox_id = $1
          returning auth_failure_count`,
          [mailboxId],
        );
    return rows[0]?.auth_failure_count ?? 0;
  }

  async deleteCredential(mailboxId: string): Promise<void> {
    await this.db.query(`delete from public.imap_credentials where mailbox_id = $1`, [mailboxId]);
  }

  /** IMAP mailboxes that are switched on and have a credential to poll with. */
  async pollable(): Promise<PollableMailbox[]> {
    const { rows } = await this.db.query<{ id: string; org_id: string }>(
      `select m.id, m.org_id
         from public.mailboxes m
         join public.imap_credentials c on c.mailbox_id = m.id
        where m.provider = 'imap'
          and m.status = 'active'
          and m.sort_enabled
          and c.auth_failure_count < $1
        order by m.id`,
      [AUTH_FAILURE_LIMIT],
    );
    return rows.map((r) => ({ id: r.id, orgId: r.org_id }));
  }

  /**
   * Mailboxes past the failure limit that the Worker has not yet marked
   * needs_reauth — because the report at the fifth failure did not get
   * through. Re-reported until it does; the Worker's side is idempotent.
   */
  async unreportedReauth(): Promise<string[]> {
    const { rows } = await this.db.query<{ id: string }>(
      `select m.id
         from public.mailboxes m
         join public.imap_credentials c on c.mailbox_id = m.id
        where m.provider = 'imap' and m.status = 'active'
          and c.auth_failure_count >= $1`,
      [AUTH_FAILURE_LIMIT],
    );
    return rows.map((r) => r.id);
  }

  /**
   * A lease on one mailbox's poll. Succeeds if nobody holds it, it has
   * lapsed, or we already hold it. The lapse is what frees a mailbox whose
   * poller died mid-poll.
   */
  async claimLease(mailboxId: string, orgId: string, holder: string, ttlMs: number): Promise<boolean> {
    const { rows } = await this.db.query(
      `insert into public.imap_poll_state (mailbox_id, org_id, lease_holder, lease_until)
       values ($1, $2, $3, now() + ($4::int * interval '1 millisecond'))
       on conflict (mailbox_id) do update set
         lease_holder = excluded.lease_holder,
         lease_until = excluded.lease_until
       where public.imap_poll_state.lease_until is null
          or public.imap_poll_state.lease_until < now()
          or public.imap_poll_state.lease_holder = excluded.lease_holder
       returning mailbox_id`,
      [mailboxId, orgId, holder, ttlMs],
    );
    return rows.length > 0;
  }

  async releaseLease(mailboxId: string, holder: string): Promise<void> {
    await this.db.query(
      `update public.imap_poll_state set lease_holder = null, lease_until = null
        where mailbox_id = $1 and lease_holder = $2`,
      [mailboxId, holder],
    );
  }

  async cursor(mailboxId: string): Promise<ImapCursor> {
    const { rows } = await this.db.query<{ cursor: ImapCursor }>(
      `select cursor from public.imap_poll_state where mailbox_id = $1`,
      [mailboxId],
    );
    const cursor = rows[0]?.cursor;
    return cursor && cursor.kind === "imap" ? cursor : { kind: "imap", inbox: null, polledAt: null };
  }

  async recordPoll(
    mailboxId: string,
    outcome: { ok: true; cursor: ImapCursor } | { ok: false; error: string },
  ): Promise<number> {
    const { rows } = outcome.ok
      ? await this.db.query<{ consecutive_failures: number }>(
          `update public.imap_poll_state
              set cursor = $2::jsonb, last_polled_at = now(), last_error = null,
                  consecutive_failures = 0
            where mailbox_id = $1
          returning consecutive_failures`,
          [mailboxId, JSON.stringify(outcome.cursor)],
        )
      : await this.db.query<{ consecutive_failures: number }>(
          `update public.imap_poll_state
              set last_error = $2, consecutive_failures = consecutive_failures + 1
            where mailbox_id = $1
          returning consecutive_failures`,
          [mailboxId, outcome.error.slice(0, 500)],
        );
    return rows[0]?.consecutive_failures ?? 0;
  }

  /** A new password starts a clean slate: the old failures were the old password's. */
  async resetPollState(mailboxId: string): Promise<void> {
    await this.db.query(
      `update public.imap_poll_state set consecutive_failures = 0, last_error = null
        where mailbox_id = $1`,
      [mailboxId],
    );
  }
}
