import { describe, expect, it, beforeEach, vi } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from "jose";
import { verifyIdToken } from "@/lib/oauth/providers";

const KID = "test-key-1";

// jose caches the JWKS behind a module-level remote key set, so a single
// keypair has to serve every test in this file.
const pair = await generateKeyPair("RS256", { extractable: true });
const privateKey = pair.privateKey;
const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: KID, alg: "RS256" };

beforeEach(() => {
  // Both Google's and Microsoft's JWKS endpoints serve the same shape.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
});

async function signIdToken(payload: JWTPayload, issuer: string, audience: string) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuedAt()
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime("10m")
    .sign(privateKey);
}

const GOOGLE_ISS = "https://accounts.google.com";
const GOOGLE_AUD = "google-test-client-id";
const MS_TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const MS_ISS = `https://login.microsoftonline.com/${MS_TENANT}/v2.0`;
const MS_AUD = "microsoft-test-client-id";

describe("verifyIdToken :: google", () => {
  it("returns the verified identity", async () => {
    const idToken = await signIdToken(
      {
        sub: "google-sub-123",
        email: "Sam@Example.com",
        email_verified: true,
        name: "Sam Rivera",
        picture: "https://example.com/a.png",
        nonce: "nonce-1",
      },
      GOOGLE_ISS,
      GOOGLE_AUD,
    );

    await expect(
      verifyIdToken({ provider: "google", idToken, nonce: "nonce-1" }),
    ).resolves.toEqual({
      subject: "google-sub-123",
      email: "sam@example.com",
      emailVerified: true,
      name: "Sam Rivera",
      avatarUrl: "https://example.com/a.png",
      tenantId: null,
    });
  });

  it("rejects a replayed token whose nonce does not match", async () => {
    const idToken = await signIdToken(
      { sub: "s", email: "a@b.com", email_verified: true, nonce: "other" },
      GOOGLE_ISS,
      GOOGLE_AUD,
    );
    await expect(
      verifyIdToken({ provider: "google", idToken, nonce: "nonce-1" }),
    ).rejects.toMatchObject({ code: "nonce_mismatch" });
  });

  it("rejects a token minted for a different client", async () => {
    const idToken = await signIdToken(
      { sub: "s", email: "a@b.com", email_verified: true, nonce: "n" },
      GOOGLE_ISS,
      "some-other-app",
    );
    await expect(
      verifyIdToken({ provider: "google", idToken, nonce: "n" }),
    ).rejects.toThrow();
  });

  it("refuses an unverified email, which would allow account takeover", async () => {
    const idToken = await signIdToken(
      { sub: "s", email: "victim@corp.com", email_verified: false, nonce: "n" },
      GOOGLE_ISS,
      GOOGLE_AUD,
    );
    await expect(
      verifyIdToken({ provider: "google", idToken, nonce: "n" }),
    ).rejects.toMatchObject({ code: "email_unverified" });
  });

  it("rejects a token from an issuer that is not Google", async () => {
    const idToken = await signIdToken(
      { sub: "s", email: "a@b.com", email_verified: true, nonce: "n" },
      "https://evil.example.com",
      GOOGLE_AUD,
    );
    await expect(
      verifyIdToken({ provider: "google", idToken, nonce: "n" }),
    ).rejects.toThrow();
  });
});

describe("verifyIdToken :: microsoft", () => {
  it("prefers the stable oid claim over the pairwise sub", async () => {
    const idToken = await signIdToken(
      {
        sub: "pairwise-sub",
        oid: "ms-object-id",
        tid: MS_TENANT,
        preferred_username: "Dana@Contoso.com",
        name: "Dana Kim",
        nonce: "n",
      },
      MS_ISS,
      MS_AUD,
    );

    await expect(
      verifyIdToken({ provider: "microsoft", idToken, nonce: "n" }),
    ).resolves.toEqual({
      subject: "ms-object-id",
      email: "dana@contoso.com",
      emailVerified: true,
      name: "Dana Kim",
      avatarUrl: null,
      tenantId: MS_TENANT,
    });
  });

  it("rejects an issuer that does not match the tenant claim", async () => {
    const idToken = await signIdToken(
      {
        sub: "s",
        oid: "o",
        tid: MS_TENANT,
        preferred_username: "a@b.com",
        nonce: "n",
      },
      "https://login.microsoftonline.com/some-other-tenant/v2.0",
      MS_AUD,
    );
    await expect(
      verifyIdToken({ provider: "microsoft", idToken, nonce: "n" }),
    ).rejects.toMatchObject({ code: "issuer_mismatch" });
  });

  it("rejects a token with no usable mail address", async () => {
    const idToken = await signIdToken(
      { sub: "s", oid: "o", tid: MS_TENANT, preferred_username: "no-at-sign", nonce: "n" },
      MS_ISS,
      MS_AUD,
    );
    await expect(
      verifyIdToken({ provider: "microsoft", idToken, nonce: "n" }),
    ).rejects.toMatchObject({ code: "no_email" });
  });
});
