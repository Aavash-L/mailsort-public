import { describe, expect, it } from "vitest";
import {
  buildAuthorizeUrl,
  redirectUri,
  scopesFor,
  assertMailboxScopeGranted,
  OAuthError,
  MICROSOFT_SHARED_SCOPE,
} from "@/lib/oauth/providers";

function parse(url: string) {
  const parsed = new URL(url);
  return {
    url: parsed,
    params: Object.fromEntries(parsed.searchParams),
  };
}

describe("buildAuthorizeUrl", () => {
  const base = {
    state: "state-value",
    codeChallenge: "challenge-value",
    nonce: "nonce-value",
  };

  it("asks Google for offline access so we get a refresh token", () => {
    const { url, params } = parse(
      buildAuthorizeUrl({ provider: "google", ...base }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(params.access_type).toBe("offline");
    expect(params.prompt).toBe("consent");
    expect(params.response_type).toBe("code");
    expect(params.code_challenge_method).toBe("S256");
    expect(params.code_challenge).toBe("challenge-value");
    expect(params.nonce).toBe("nonce-value");
    expect(params.redirect_uri).toBe(
      "https://app.test.local/api/auth/google/callback",
    );
  });

  it("requests gmail.modify and nothing that could send mail", () => {
    const { params } = parse(buildAuthorizeUrl({ provider: "google", ...base }));
    const scopes = params.scope.split(" ");
    expect(scopes).toContain("https://www.googleapis.com/auth/gmail.modify");
    expect(scopes.some((s) => s.includes("gmail.send"))).toBe(false);
    expect(scopes.some((s) => s.includes("gmail.compose"))).toBe(false);
    expect(scopes.some((s) => s.endsWith("/auth/gmail"))).toBe(false);
  });

  it("requests offline_access and Mail.ReadWrite from Microsoft", () => {
    const { url, params } = parse(
      buildAuthorizeUrl({ provider: "microsoft", ...base }),
    );
    expect(url.pathname).toBe("/common/oauth2/v2.0/authorize");
    const scopes = params.scope.split(" ");
    expect(scopes).toContain("offline_access");
    expect(scopes).toContain("https://graph.microsoft.com/Mail.ReadWrite");
    expect(scopes).not.toContain(MICROSOFT_SHARED_SCOPE);
    expect(params.response_mode).toBe("query");
  });

  it("adds the shared-mailbox scope only when asked", () => {
    expect(scopesFor("microsoft", { shared: true })).toContain(
      MICROSOFT_SHARED_SCOPE,
    );
    const { params } = parse(
      buildAuthorizeUrl({ provider: "microsoft", shared: true, ...base }),
    );
    expect(params.scope.split(" ")).toContain(MICROSOFT_SHARED_SCOPE);
  });

  it("passes a login hint through when we know the address", () => {
    const { params } = parse(
      buildAuthorizeUrl({ provider: "google", loginHint: "a@b.com", ...base }),
    );
    expect(params.login_hint).toBe("a@b.com");
  });

  it("derives the redirect uri from the app url", () => {
    expect(redirectUri("microsoft")).toBe(
      "https://app.test.local/api/auth/microsoft/callback",
    );
  });
});

describe("assertMailboxScopeGranted", () => {
  it("accepts a grant that includes gmail.modify", () => {
    expect(() =>
      assertMailboxScopeGranted("google", [
        "openid",
        "https://www.googleapis.com/auth/gmail.modify",
      ]),
    ).not.toThrow();
  });

  it("rejects a Google grant where the user unchecked mail access", () => {
    expect(() =>
      assertMailboxScopeGranted("google", ["openid", "email", "profile"]),
    ).toThrowError(OAuthError);
  });

  it("accepts either shape Microsoft returns", () => {
    expect(() =>
      assertMailboxScopeGranted("microsoft", ["Mail.ReadWrite"]),
    ).not.toThrow();
    expect(() =>
      assertMailboxScopeGranted("microsoft", [
        "https://graph.microsoft.com/Mail.ReadWrite",
      ]),
    ).not.toThrow();
  });

  it("rejects read-only Microsoft grants", () => {
    expect(() =>
      assertMailboxScopeGranted("microsoft", ["Mail.Read", "offline_access"]),
    ).toThrowError(/Mailbox permission was not granted/);
  });
});
