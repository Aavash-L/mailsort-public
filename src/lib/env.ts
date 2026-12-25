import { z } from "zod";

/**
 * Fail loud at boot rather than at 3am inside a queue worker.
 *
 * Provider credentials are validated separately from core config: a
 * deployment that only offers Gmail should not need Microsoft keys, and a
 * half-configured provider should fail when someone tries to use it, not
 * take down every route that happens to import this module.
 */
const coreSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  // Supabase's current key format: sb_publishable_… is safe in the browser,
  // sb_secret_… bypasses RLS and must never leave the server.
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
  SUPABASE_SECRET_KEY: z.string().startsWith("sb_secret_"),
  NEXT_PUBLIC_APP_URL: z.string().url(),

  /**
   * Gmail push needs a Pub/Sub topic. Optional: without it a mailbox still
   * sorts, just on the delta sweep's cadence rather than instantly.
   */
  GMAIL_PUBSUB_TOPIC: z.string().optional(),
  /**
   * Set while the Google OAuth app is still in "Testing". Google expires
   * refresh tokens after seven days in that state, so mailboxes need
   * reconnecting weekly and the UI should say so before it happens rather
   * than after. Unset it the day verification comes through.
   */
  GOOGLE_OAUTH_TESTING: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
  /**
   * Shared secret proving a webhook call came from us. Used for the Pub/Sub
   * push endpoint and as the Graph clientState fallback.
   */
  WEBHOOK_SECRET: z.string().min(16).optional(),
});

export type ServerEnv = z.infer<typeof coreSchema>;

let cachedCore: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cachedCore) return cachedCore;
  cachedCore = parseOrThrow(coreSchema, process.env, "core configuration");
  return cachedCore;
}

// --- provider credentials ---------------------------------------------------

export type ConfigurableProvider = "google" | "microsoft";

export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
  /** Microsoft only; "common" keeps the app multi-tenant. */
  tenant: string;
}

const googleSchema = z.object({
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
});

const microsoftSchema = z.object({
  MICROSOFT_CLIENT_ID: z.string().min(1),
  MICROSOFT_CLIENT_SECRET: z.string().min(1),
  MICROSOFT_TENANT: z.string().default("common"),
});

export class ProviderNotConfiguredError extends Error {
  constructor(readonly provider: ConfigurableProvider) {
    super(
      `${provider} sign-in is not configured on this deployment. ` +
        `Set ${provider.toUpperCase()}_CLIENT_ID and ` +
        `${provider.toUpperCase()}_CLIENT_SECRET.`,
    );
    this.name = "ProviderNotConfiguredError";
  }
}

export function providerCredentials(
  provider: ConfigurableProvider,
): ProviderCredentials {
  if (provider === "google") {
    const env = parseOrThrow(googleSchema, process.env, "Google credentials");
    return {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      tenant: "common",
    };
  }
  const env = parseOrThrow(microsoftSchema, process.env, "Microsoft credentials");
  return {
    clientId: env.MICROSOFT_CLIENT_ID,
    clientSecret: env.MICROSOFT_CLIENT_SECRET,
    tenant: env.MICROSOFT_TENANT || "common",
  };
}

// --- model access -----------------------------------------------------------

const anthropicSchema = z.object({
  ANTHROPIC_API_KEY: z.string().min(10),
});

/**
 * Validated where it is used, like the provider credentials: a deployment
 * without a key should fail at classification time with a clear message,
 * not refuse to boot.
 */
export function anthropicApiKey(): string {
  const parsed = anthropicSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Classification and the onboarding chat " +
        "cannot run without it.",
    );
  }
  return parsed.data.ANTHROPIC_API_KEY;
}

/** Days a Google refresh token survives while the app is unverified. */
export const TESTING_TOKEN_DAYS = 7;

export function googleTokensExpireWeekly(): boolean {
  return coreSchema.safeParse(process.env).data?.GOOGLE_OAUTH_TESTING === true;
}

export function isClassifierConfigured(): boolean {
  return anthropicSchema.safeParse(process.env).success;
}

/** Lets the UI offer only the providers this deployment can actually serve. */
export function isProviderConfigured(provider: ConfigurableProvider): boolean {
  const schema = provider === "google" ? googleSchema : microsoftSchema;
  return schema.safeParse(process.env).success;
}

export function configuredProviders(): ConfigurableProvider[] {
  return (["google", "microsoft"] as const).filter(isProviderConfigured);
}

// --- helpers ----------------------------------------------------------------

function parseOrThrow<T extends z.ZodType>(
  schema: T,
  source: unknown,
  label: string,
): z.infer<T> {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("\n  ");
    throw new Error(`Invalid or missing ${label}:\n  ${missing}`);
  }
  return parsed.data;
}

export const publicEnv = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!,
  supabasePublishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
};
