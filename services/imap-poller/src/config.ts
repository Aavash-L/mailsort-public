import { randomUUID } from "node:crypto";
import { z } from "zod";

/**
 * Fail at boot, loudly, rather than at the first poll. Nothing here is
 * logged: three of these values are secrets.
 */
const schema = z.object({
  /** Postgres as the mailsort_imap role, through Supabase's pooler. */
  DATABASE_URL: z.string().startsWith("postgres"),
  /**
   * Supabase's CA certificate (PEM). The connection carries credential
   * ciphertext and mailbox state, so it is verified, not merely encrypted.
   * Optional only outside production.
   */
  DATABASE_CA_CERT: z.string().optional(),
  /** "v1:<base64 32 bytes>[,v2:...]". See crypto.ts. */
  IMAP_CREDENTIAL_KEYS: z.string().min(10),
  /** Shared with the Worker; signs requests both ways. */
  IMAP_SERVICE_SECRET: z.string().min(32),
  /** Where the Worker lives, for handing it changes to sort. */
  MAIN_APP_URL: z.string().url(),
  PORT: z.coerce.number().int().default(8080),
  POLL_INTERVAL_MS: z.coerce.number().int().min(30_000).default(120_000),
  POLL_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
  NODE_ENV: z.string().optional(),
  FLY_MACHINE_ID: z.string().optional(),
});

export type Config = z.infer<typeof schema> & { instanceId: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`imap-poller is misconfigured:\n  ${problems.join("\n  ")}`);
  }
  if (parsed.data.NODE_ENV === "production" && !parsed.data.DATABASE_CA_CERT) {
    throw new Error("DATABASE_CA_CERT is required in production");
  }
  return {
    ...parsed.data,
    MAIN_APP_URL: parsed.data.MAIN_APP_URL.replace(/\/$/, ""),
    instanceId: parsed.data.FLY_MACHINE_ID ?? randomUUID(),
  };
}
