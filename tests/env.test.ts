import { describe, expect, it, afterEach } from "vitest";
import {
  configuredProviders,
  isProviderConfigured,
  providerCredentials,
  serverEnv,
} from "@/lib/env";

const GOOGLE_KEYS = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;
const MS_KEYS = ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"] as const;

function withoutEnv(keys: readonly string[], fn: () => void) {
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
}

afterEach(() => {
  for (const k of [...GOOGLE_KEYS, ...MS_KEYS]) {
    if (!process.env[k]) process.env[k] = `restored-${k}`;
  }
});

describe("provider configuration", () => {
  it("reports both providers configured when both have credentials", () => {
    expect(configuredProviders()).toEqual(["google", "microsoft"]);
  });

  it("returns credentials for a configured provider", () => {
    expect(providerCredentials("google")).toEqual({
      clientId: "google-test-client-id",
      clientSecret: "google-test-client-secret",
      tenant: "common",
    });
  });

  it("defaults the Microsoft tenant to common for multi-tenant apps", () => {
    withoutEnv(["MICROSOFT_TENANT"], () => {
      expect(providerCredentials("microsoft").tenant).toBe("common");
    });
  });

  /**
   * Regression: a single serverEnv() call used to validate every provider at
   * once, so an unset Microsoft secret 500'd the entire Google sign-in.
   */
  it("keeps Google usable when Microsoft is not configured", () => {
    withoutEnv(MS_KEYS, () => {
      expect(isProviderConfigured("microsoft")).toBe(false);
      expect(isProviderConfigured("google")).toBe(true);
      expect(configuredProviders()).toEqual(["google"]);
      expect(() => providerCredentials("google")).not.toThrow();
      expect(() => serverEnv()).not.toThrow();
    });
  });

  it("keeps Microsoft usable when Google is not configured", () => {
    withoutEnv(GOOGLE_KEYS, () => {
      expect(configuredProviders()).toEqual(["microsoft"]);
      expect(() => providerCredentials("microsoft")).not.toThrow();
    });
  });

  it("treats an empty string as unconfigured, not as a credential", () => {
    const saved = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_SECRET = "";
    expect(isProviderConfigured("google")).toBe(false);
    process.env.GOOGLE_CLIENT_SECRET = saved;
  });

  it("names the missing variables when asked for absent credentials", () => {
    withoutEnv(MS_KEYS, () => {
      expect(() => providerCredentials("microsoft")).toThrowError(
        /MICROSOFT_CLIENT_ID/,
      );
    });
  });

  it("still requires core Supabase configuration", () => {
    expect(serverEnv().NEXT_PUBLIC_SUPABASE_URL).toContain("supabase.co");
  });
});
