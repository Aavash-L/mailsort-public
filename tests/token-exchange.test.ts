import { describe, expect, it, vi } from "vitest";
import {
  exchangeCode,
  refreshAccessToken,
  OAuthError,
} from "@/lib/oauth/providers";

function mockTokenEndpoint(
  body: Record<string, unknown>,
  init: { ok?: boolean; status?: number } = {},
) {
  const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
    new Response(JSON.stringify(body), {
      status: init.status ?? (init.ok === false ? 400 : 200),
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sentBody(fetchMock: { mock: { calls: unknown[][] } }) {
  const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
  return Object.fromEntries(new URLSearchParams(options.body as string));
}

describe("exchangeCode", () => {
  it("posts the PKCE verifier and client credentials", async () => {
    const fetchMock = mockTokenEndpoint({
      access_token: "at",
      refresh_token: "rt",
      expires_in: 3600,
      scope: "openid https://www.googleapis.com/auth/gmail.modify",
      id_token: "idt",
    });

    const result = await exchangeCode({
      provider: "google",
      code: "auth-code",
      codeVerifier: "verifier",
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://oauth2.googleapis.com/token");
    const body = sentBody(fetchMock);
    expect(body).toMatchObject({
      grant_type: "authorization_code",
      code: "auth-code",
      code_verifier: "verifier",
      client_id: "google-test-client-id",
      client_secret: "google-test-client-secret",
      redirect_uri: "https://app.test.local/api/auth/google/callback",
    });

    expect(result.accessToken).toBe("at");
    expect(result.refreshToken).toBe("rt");
    expect(result.scopes).toContain("https://www.googleapis.com/auth/gmail.modify");
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("surfaces the provider's own error code", async () => {
    mockTokenEndpoint(
      { error: "invalid_grant", error_description: "Code was already used" },
      { ok: false },
    );

    await expect(
      exchangeCode({ provider: "google", code: "x", codeVerifier: "v" }),
    ).rejects.toMatchObject({
      name: "OAuthError",
      code: "invalid_grant",
      message: "Code was already used",
    });
  });

  it("treats a 200 with no access_token as a failure", async () => {
    mockTokenEndpoint({ token_type: "Bearer" });
    await expect(
      exchangeCode({ provider: "microsoft", code: "x", codeVerifier: "v" }),
    ).rejects.toBeInstanceOf(OAuthError);
  });
});

describe("refreshAccessToken", () => {
  it("echoes the scope list back to Microsoft", async () => {
    const fetchMock = mockTokenEndpoint({
      access_token: "at2",
      expires_in: 3599,
    });
    await refreshAccessToken({
      provider: "microsoft",
      refreshToken: "rt",
      scopes: ["offline_access", "https://graph.microsoft.com/Mail.ReadWrite"],
    });
    const body = sentBody(fetchMock);
    expect(body.grant_type).toBe("refresh_token");
    expect(body.scope).toBe(
      "offline_access https://graph.microsoft.com/Mail.ReadWrite",
    );
  });

  it("omits scope for Google, which rejects it on refresh", async () => {
    const fetchMock = mockTokenEndpoint({ access_token: "at2", expires_in: 3599 });
    const result = await refreshAccessToken({
      provider: "google",
      refreshToken: "rt",
    });
    expect(sentBody(fetchMock).scope).toBeUndefined();
    // Google does not rotate refresh tokens on every refresh.
    expect(result.refreshToken).toBeNull();
  });
});
