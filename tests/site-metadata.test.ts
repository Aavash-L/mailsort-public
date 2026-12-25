import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * What a shared link and a browser tab show. The homepage once previewed as
 * bare text, and five pages titled themselves "X — Mailsort · Mailsort".
 */

const app = path.resolve(__dirname, "..", "src", "app");

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return pages(full);
    return name === "page.tsx" ? [full] : [];
  });
}

describe("page titles", () => {
  it("never repeat the brand the layout template already appends", () => {
    for (const file of pages(app)) {
      const source = readFileSync(file, "utf8");
      const title = source.match(/title:\s*([^\n]+)/)?.[1] ?? "";
      if (title.includes("absolute")) continue;
      expect(title, path.relative(app, file)).not.toMatch(/BRAND\.name|Mailsort/);
    }
  });

  it("are set on every public page", () => {
    for (const page of ["page.tsx", "sign-in/page.tsx", "sign-up/page.tsx", "forgot-password/page.tsx", "gmail-beta/page.tsx", "waitlist/page.tsx"]) {
      expect(readFileSync(path.join(app, page), "utf8"), page).toMatch(/export const metadata/);
    }
  });
});

describe("link previews", () => {
  it("have an image of the size every chat app expects", () => {
    const png = readFileSync(path.join(app, "opengraph-image.png"));
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
    // Small enough that no preview fetcher gives up on it.
    expect(png.length).toBeLessThan(300 * 1024);
    expect(existsSync(path.join(app, "twitter-image.png"))).toBe(true);
  });

  it("resolve against the public origin and ask for the large card", () => {
    const layout = readFileSync(path.join(app, "layout.tsx"), "utf8");
    expect(layout).toContain("metadataBase");
    expect(layout).toContain('card: "summary_large_image"');
    // A page that sets its own twitter block replaces the layout's whole.
    const home = readFileSync(path.join(app, "page.tsx"), "utf8");
    expect(home).toContain('card: "summary_large_image"');
    expect(home).toContain("siteName");
  });

  it("have every icon a browser or phone asks for", () => {
    for (const icon of ["icon.svg", "favicon.ico", "apple-icon.png"]) {
      expect(existsSync(path.join(app, icon)), icon).toBe(true);
    }
  });
});
