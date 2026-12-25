import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const src = path.resolve(__dirname, "..", "src");
const read = (p: string) => readFileSync(path.join(src, p), "utf8");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith(".tsx") ? [full] : [];
  });
}

describe("menus", () => {
  /**
   * Base UI throws when a group label renders outside a group, and the error
   * boundary takes the whole page with it. The workspace switcher did exactly
   * that the first time it was opened.
   */
  it("only use DropdownMenuLabel inside DropdownMenuGroup", () => {
    for (const file of files(src)) {
      if (file.endsWith(path.join("ui", "dropdown-menu.tsx"))) continue;
      const source = readFileSync(file, "utf8");
      const labels = source.match(/<DropdownMenuLabel\b/g)?.length ?? 0;
      if (labels === 0) continue;
      const groups = source.match(/<DropdownMenuGroup\b/g)?.length ?? 0;
      expect(groups, path.relative(src, file)).toBeGreaterThanOrEqual(labels);
    }
  });
});

describe("the signed-in shell", () => {
  it("does not carry the marketing footer", () => {
    const layout = read("app/app/layout.tsx");
    expect(layout).not.toContain("SiteFooter");
    expect(layout).toContain("AppShell");
  });

  it("never resumes sorting except from an explicit control", () => {
    // The only caller of the sorting endpoint is the shared hook, and the
    // hook runs only from an onClick.
    const hook = read("components/mailbox/sorting-toggle.tsx");
    expect(hook).toContain("/sorting`");
    for (const file of files(src)) {
      if (file.endsWith("sorting-toggle.tsx")) continue;
      expect(readFileSync(file, "utf8"), path.relative(src, file)).not.toMatch(/\/sorting`/);
    }
    const actions = read("components/mailbox/mailbox-actions.tsx");
    expect(actions).toMatch(/onClick=\{\(\) => void toggle\(\)\}/);
    expect(read("components/mailbox/mailbox-overview.tsx")).not.toContain("useEffect");
  });

  it("counts mailbox activity exactly instead of reading capped rows", () => {
    const page = read("app/app/page.tsx");
    expect(page).toContain('count: "exact", head: true');
  });
});

describe("billing actions", () => {
  const billing = read("components/settings/billing-settings.tsx");

  it("say which way a plan change goes", () => {
    expect(billing).toContain("Upgrade to");
    expect(billing).toContain("Downgrade to");
    // Without a subscription a cheaper plan still starts a paid checkout.
    expect(billing).toContain("Subscribe to");
  });

  it("explain a granted plan without inventing a renewal", () => {
    expect(billing).toContain("Granted plan");
    expect(billing).toContain("nothing to renew");
  });
});

describe("themes", () => {
  /** A hard-coded colour looks right in one theme and wrong in the other. */
  it("keep app screens on theme tokens", () => {
    for (const dir of ["components/app-shell", "components/mailbox", "components/settings"]) {
      for (const file of files(path.join(src, dir))) {
        expect(readFileSync(file, "utf8"), path.relative(src, file)).not.toMatch(
          /(?:bg|text|border)-\[#[0-9a-f]{3,8}\]/i,
        );
      }
    }
  });

  it("default to light, so the site looks as designed until someone chooses", () => {
    const theme = read("components/theme.tsx");
    expect(theme).toContain('defaultTheme="light"');
    expect(read("app/layout.tsx")).toContain("suppressHydrationWarning");
    expect(read("app/globals.css")).toMatch(/\.dark \{[^}]*--background/);
  });
});

describe("Ask Mailsort", () => {
  const assistant = read("components/assistant/assistant.tsx");

  /** A preview is only a preview: saving happens in exactly one place. */
  it("saves a change only from the Apply button", () => {
    const puts = assistant.match(/method: "PUT"/g) ?? [];
    expect(puts).toHaveLength(1);
    const applyFn = assistant.indexOf("async function apply(");
    expect(assistant.indexOf('method: "PUT"')).toBeGreaterThan(applyFn);
    expect(assistant).toMatch(/onApply=\{\(\) => void apply\(/);
  });

  it("never lets two versions of a change both be applied", () => {
    expect(assistant).toContain('"superseded"');
  });

  it("is available across the signed-in app, except during setup", () => {
    expect(read("app/app/layout.tsx")).toContain("AssistantProvider");
    expect(assistant).toContain('pathname.startsWith("/app/onboarding")');
  });
});
