import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BRAND } from "@/lib/brand";

const src = (p: string) =>
  readFileSync(path.resolve(__dirname, "../src", p), "utf8");

/**
 * Help used to be a bare `mailto:`. That hands off to whatever the operating
 * system has registered as the mail handler — which may be an app the person
 * never uses, a different browser from the one they are reading in, or
 * nothing at all. Someone clicking Help is by definition already stuck, so a
 * link that can do nothing is the worst place to put one.
 */
describe("reaching support", () => {
  it("points Help at a page rather than the operating system", () => {
    for (const file of [
      "components/app-shell/app-shell.tsx",
      "components/site-footer.tsx",
    ]) {
      const text = src(file);
      expect(text, file).toContain('href="/help"');
      expect(text, file).not.toMatch(/mailto:/);
    }
  });

  it("always shows the address, so it works with no mail app at all", () => {
    const contact = src("components/contact-options.tsx");
    // Rendered as text and selectable, not hidden behind a protocol handler.
    expect(contact).toContain("{email}");
    expect(contact).toContain("clipboard.writeText");
  });

  /** Ordinary https, so these open in the browser already being used. */
  it("offers webmail compose links that cannot be routed elsewhere", () => {
    const contact = src("components/contact-options.tsx");
    expect(contact).toContain("https://mail.google.com/mail/?view=cm");
    expect(contact).toContain("https://outlook.live.com/mail/0/deeplink/compose");
  });

  it("still offers the mail app for people who have one", () => {
    expect(src("components/contact-options.tsx")).toContain("mailto:");
  });

  it("reads the address from the brand, never hardcoded", () => {
    const page = src("app/help/page.tsx");
    expect(page).toContain("BRAND.supportEmail");
    expect(page).not.toContain(BRAND.supportEmail);
  });

  it("is listed in the sitemap so it can be found", () => {
    expect(src("app/sitemap.ts")).toContain('"/help"');
  });
});
