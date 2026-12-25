import { describe, expect, it } from "vitest";
import { codeChallengeFor, createPkcePair, randomToken } from "@/lib/oauth/pkce";

describe("pkce", () => {
  it("matches the RFC 7636 appendix B test vector", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    await expect(codeChallengeFor(verifier)).resolves.toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("produces url-safe tokens with no padding", () => {
    for (let i = 0; i < 50; i++) {
      expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it("never repeats a verifier", async () => {
    const pairs = await Promise.all(
      Array.from({ length: 20 }, () => createPkcePair()),
    );
    expect(new Set(pairs.map((p) => p.verifier)).size).toBe(20);
    for (const pair of pairs) {
      await expect(codeChallengeFor(pair.verifier)).resolves.toBe(pair.challenge);
    }
  });
});
