import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for app passwords.
 *
 * Keys come from IMAP_CREDENTIAL_KEYS as "v1:<base64>,v2:<base64>". The
 * highest version encrypts; any listed version decrypts, so a key can be
 * rotated by adding v2, re-saving credentials, then dropping v1.
 *
 * The mailbox id is bound in as associated data. Ciphertext moved onto a
 * different mailbox's row fails authentication instead of logging that
 * mailbox in as someone else.
 */

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
  keyVersion: number;
}

export class KeyRing {
  private readonly keys: Map<number, Buffer>;
  readonly current: number;

  constructor(spec: string) {
    this.keys = new Map();
    for (const entry of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
      const match = /^v(\d+):(.+)$/.exec(entry);
      if (!match) throw new Error("IMAP_CREDENTIAL_KEYS entries look like v1:<base64>");
      const key = Buffer.from(match[2]!, "base64");
      if (key.length !== 32) {
        throw new Error(`IMAP_CREDENTIAL_KEYS v${match[1]} must be 32 bytes of base64`);
      }
      this.keys.set(Number(match[1]), key);
    }
    if (this.keys.size === 0) throw new Error("IMAP_CREDENTIAL_KEYS is empty");
    this.current = Math.max(...this.keys.keys());
  }

  encrypt(plaintext: string, mailboxId: string): EncryptedSecret {
    const key = this.keys.get(this.current)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad(mailboxId));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { ciphertext, iv, tag: cipher.getAuthTag(), keyVersion: this.current };
  }

  decrypt(secret: EncryptedSecret, mailboxId: string): string {
    const key = this.keys.get(secret.keyVersion);
    if (!key) throw new Error(`No IMAP credential key v${secret.keyVersion} is configured`);
    const decipher = createDecipheriv("aes-256-gcm", key, secret.iv);
    decipher.setAAD(aad(mailboxId));
    decipher.setAuthTag(secret.tag);
    return Buffer.concat([decipher.update(secret.ciphertext), decipher.final()]).toString("utf8");
  }
}

function aad(mailboxId: string): Buffer {
  return Buffer.from(`mailsort-imap-credential:${mailboxId}`, "utf8");
}

/** For DEPLOYMENT.md: `node -e` prints a fresh key spec. */
export function generateKeySpec(version = 1): string {
  return `v${version}:${randomBytes(32).toString("base64")}`;
}
