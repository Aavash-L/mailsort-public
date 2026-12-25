import { describe, expect, it } from "vitest";
import {
  MAX_BODY_BYTES,
  MAX_WEBHOOK_BODY_BYTES,
  bodyLimitFor,
  isOversizedBody,
} from "@/lib/request-size";

function post(path: string, length?: string) {
  return new Request(`https://getmailsort.com${path}`, {
    method: "POST",
    headers: length === undefined ? {} : { "content-length": length },
  });
}

describe("capping request bodies", () => {
  it("refuses a body past the limit on an ordinary route", () => {
    expect(isOversizedBody(post("/api/signup", String(MAX_BODY_BYTES + 1)))).toBe(true);
    expect(isOversizedBody(post("/api/signup", String(MAX_BODY_BYTES)))).toBe(false);
  });

  it("gives webhooks room for a batched delivery", () => {
    expect(bodyLimitFor("/api/webhooks/stripe")).toBe(MAX_WEBHOOK_BODY_BYTES);
    expect(isOversizedBody(post("/api/webhooks/stripe", String(MAX_BODY_BYTES * 2)))).toBe(false);
    expect(isOversizedBody(post("/api/webhooks/stripe", String(MAX_WEBHOOK_BODY_BYTES + 1)))).toBe(true);
  });

  it("leaves Inngest alone, which carries step state and is signed", () => {
    expect(isOversizedBody(post("/api/inngest", String(50 * 1024 * 1024)))).toBe(false);
  });

  it("refuses a length that is not a number", () => {
    expect(isOversizedBody(post("/api/signup", "lots"))).toBe(true);
  });

  it("lets a request with no declared length through", () => {
    expect(isOversizedBody(post("/api/signup"))).toBe(false);
  });
});
