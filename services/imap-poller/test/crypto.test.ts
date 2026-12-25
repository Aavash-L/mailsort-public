import { describe, expect, it } from "vitest";
import { KeyRing, generateKeySpec } from "../src/crypto";

describe("KeyRing", () => {
  const ring = new KeyRing(generateKeySpec());

  it("uses a fresh IV every time, so equal passwords never look equal", () => {
    const a = ring.encrypt("same-password", "m1");
    const b = ring.encrypt("same-password", "m1");
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it("rejects a tampered ciphertext or tag", () => {
    const secret = ring.encrypt("app-password", "m1");
    const flipped = Buffer.from(secret.ciphertext);
    flipped[0]! ^= 1;
    expect(() => ring.decrypt({ ...secret, ciphertext: flipped }, "m1")).toThrow();
    expect(() => ring.decrypt({ ...secret, tag: Buffer.alloc(16) }, "m1")).toThrow();
  });

  it("refuses keys that are not 32 bytes, and unknown versions", () => {
    expect(() => new KeyRing("v1:" + Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
    expect(() => new KeyRing("")).toThrow(/empty/);
    expect(() => new KeyRing("secret")).toThrow(/v1:/);
    const secret = ring.encrypt("x", "m1");
    expect(() => new KeyRing(generateKeySpec(2)).decrypt(secret, "m1")).toThrow(/v1/);
  });
});
