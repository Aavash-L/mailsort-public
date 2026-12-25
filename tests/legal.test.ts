import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BRAND } from "@/lib/brand";

/**
 * The legal pages make specific factual claims about the software. If the
 * software changes and the pages do not, the pages become untrue — which
 * matters more here than for ordinary copy.
 */
const SRC = path.resolve(__dirname, "../src");
const read = (p: string) => readFileSync(path.join(SRC, p), "utf8");

/** JSX wraps prose across lines, so match on the collapsed text. */
const collapse = (source: string) => source.replace(/\s+/g, " ");

const privacy = collapse(read("app/(legal)/privacy/page.tsx"));
const terms = collapse(read("app/(legal)/terms/page.tsx"));

describe("jurisdiction", () => {
  it("is set, not left as a placeholder", () => {
    expect(BRAND.jurisdiction.state).toBe("New Jersey");
    for (const page of [privacy, terms]) {
      expect(page).not.toMatch(/\[your (state|location|country)/i);
    }
  });

  it("names governing law and a court, not just one of them", () => {
    expect(terms).toContain("governed by the laws of");
    expect(terms).toContain("jurisdiction.courts");
  });

  it("keeps the liability cap off things that cannot be capped", () => {
    expect(terms).toMatch(/cannot lawfully be excluded/);
    expect(terms).toMatch(/Consumer Fraud Act/);
  });

  it("says where data is processed, since users may be elsewhere", () => {
    expect(privacy).toMatch(/servers in the United States/);
  });
});

describe("contact", () => {
  it("publishes one route, and both pages use the same constant", () => {
    for (const page of [privacy, terms]) {
      expect(page).toContain("BRAND.supportEmail");
      // Never hardcoded, or swapping the address misses a page.
      expect(page).not.toContain("@mailsort.app");
    }
  });

  it("tells people how to reach a person and how long it takes", () => {
    expect(privacy).toMatch(/within 30 days/);
    expect(privacy).toMatch(/data protection authority/);
  });
});

describe("claims the code has to keep true", () => {
  it("promises no message bodies, and the schema has nowhere to put one", () => {
    expect(privacy).toContain("The body of any message.");
    const migrations = path.resolve(__dirname, "../supabase/migrations");
    const sql = readFileSync(
      path.join(migrations, "0001_init.sql"),
      "utf8",
    );
    expect(sql).not.toMatch(/\b(body|body_html|snippet|raw_message)\s+text/);
  });

  it("promises no sending, and the scopes cannot send", () => {
    expect(terms).toMatch(/does not compose, send, reply to, or delete/);
    const scopes = read("lib/oauth/providers.ts");
    expect(scopes).not.toContain("gmail.send");
    expect(scopes).not.toContain("Mail.Send");
  });

  /** Required for gmail.modify verification, and reviewers look for it. */
  it("carries the Google Limited Use disclosure", () => {
    expect(privacy).toContain("Google API Services User Data Policy");
    expect(privacy).toContain("Limited Use");
    expect(privacy).toMatch(/never used for advertising/);
  });

  it("lists every subprocessor that actually sees data", () => {
    for (const vendor of [
      "Supabase",
      "Anthropic",
      // Cloudflare runs the app; Vercel never did in production.
      "Cloudflare",
      // Fly runs the IMAP poller, which holds mailbox credentials.
      "Fly.io",
      "Inngest",
      "Stripe",
    ]) {
      expect(privacy, `${vendor} missing`).toContain(vendor);
    }
  });

  it("is honest that the preview leaves our systems and is discarded", () => {
    expect(privacy).toMatch(/preview/i);
    expect(privacy).toMatch(/discarded/);
    expect(privacy).toMatch(/never written to our database/);
  });

  it("states the free allowance from the plan, not a hardcoded number", () => {
    expect(terms).toContain("free.emailsLifetime");
    expect(terms).toContain("free.backfillWindowDays");
  });
});
