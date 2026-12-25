import { beforeEach, vi } from "vitest";

/**
 * Live tests talk to the real Supabase project and a real mailbox, so they
 * need the actual .env.local. Everything else runs against deliberately fake,
 * obviously-not-real credentials, so no unit test can reach a provider.
 */
const LIVE = process.env.MAILSORT_LIVE === "1";

if (LIVE) {
  const { config } = await import("dotenv");
  config({ path: ".env.local", quiet: true });
}

const FAKE_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://test-project.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_0000000000",
  SUPABASE_SECRET_KEY: "sb_secret_test_00000000000000",
  NEXT_PUBLIC_APP_URL: "https://app.test.local",
  GOOGLE_CLIENT_ID: "google-test-client-id",
  GOOGLE_CLIENT_SECRET: "google-test-client-secret",
  MICROSOFT_CLIENT_ID: "microsoft-test-client-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-test-client-secret",
  MICROSOFT_TENANT: "common",
};

for (const [key, value] of Object.entries(FAKE_ENV)) {
  // Never clobber a real value a live run just loaded.
  if (!LIVE || !process.env[key]) process.env[key] = value;
}

beforeEach(() => {
  vi.restoreAllMocks();
});
