import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allImapPresets, enabledImapPresets, imapAccountId, imapPresetForMailbox } from "@/lib/imap/presets";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../../src", p), "utf8");

describe("IMAP presets", () => {
  it("ship Yahoo switched on and the others as config waiting for a test", () => {
    expect(enabledImapPresets().map((p) => p.id)).toEqual(["yahoo"]);
    expect(allImapPresets().map((p) => p.id)).toEqual(expect.arrayContaining(["aol", "icloud", "fastmail"]));
    for (const preset of allImapPresets()) {
      expect(preset.port).toBe(993);
      expect(preset.secure).toBe(true);
    }
  });

  it("give the connect page every step it promises", () => {
    const yahoo = enabledImapPresets()[0]!;
    expect(yahoo.label).toBe("Yahoo");
    expect(yahoo.host).toBe("imap.mail.yahoo.com");
    expect(yahoo.steps.length).toBeGreaterThanOrEqual(3);
    // Two-step verification first, or Yahoo does not offer app passwords.
    expect(yahoo.steps[0]).toMatch(/two-step verification/i);
    /**
     * Verified by hand on 23 September: the generator lives at this exact
     * page. It is not on the main Security list — the first person through
     * the flow could not find it there — and /account/security/app-passwords
     * is a 404.
     */
    expect(yahoo.appPasswordUrl).toBe(
      "https://login.yahoo.com/myaccount/security/app-password",
    );
  });

  it("recover the preset from a mailbox's account id", () => {
    const mailbox = { provider: "imap", provider_account_id: imapAccountId("yahoo", "Me@Yahoo.com") };
    expect(mailbox.provider_account_id).toBe("yahoo:me@yahoo.com");
    expect(imapPresetForMailbox(mailbox)?.name).toBe("Yahoo");
    expect(imapPresetForMailbox({ provider: "gmail", provider_account_id: "yahoo:x" })).toBeNull();
  });
});

describe("the connect page", () => {
  const buttons = read("components/auth/provider-buttons.tsx");

  it("lists Yahoo after Microsoft and Google, for connecting only", () => {
    expect(buttons.indexOf("imap.map(")).toBeGreaterThan(buttons.indexOf("usable.map("));
    expect(buttons).toMatch(/intent === "connect" && isImapConfigured\(\)/);
  });

  it("says an app password is needed before anyone clicks", () => {
    expect(buttons).toMatch(/needs an app password/);
  });

  const form = read("components/mailbox/imap-connect.tsx");

  it("never invites a password manager to fill in the real account password", () => {
    const field = form.slice(form.indexOf('id="imap-app-password"'), form.indexOf("required", form.indexOf('id="imap-app-password"')));
    expect(field).toContain('autoComplete="off"');
    expect(field).not.toMatch(/autoComplete="(current|new)-password"/);
  });

  it("forgets the password as soon as the server answers", () => {
    const answered = form.indexOf("await response.json()");
    const cleared = form.indexOf('setPassword("")');
    const branched = form.indexOf("if (!response.ok)");
    expect(cleared).toBeGreaterThan(answered);
    expect(cleared).toBeLessThan(branched);
  });
});

describe("Update app password", () => {
  it("is where an IMAP mailbox's Reconnect goes", () => {
    const reconnect = read("components/mailbox/reconnect.tsx");
    expect(reconnect).toContain("/app-password`");
  });

  it("has a permanent place in the mailbox's settings", () => {
    const detail = read("components/mailbox/mailbox-detail.tsx");
    expect(detail).toMatch(/mailbox\.provider === "imap"[\s\S]{0,800}Update app password/);
  });
});

describe("the admin page", () => {
  const admin = read("app/admin/page.tsx");

  it("shows whether the poller is up, because nothing else would say", () => {
    expect(admin).toContain("imapServiceHealth");
    expect(admin).toMatch(/Poller (online|unreachable)/);
  });

  it("counts Yahoo mailboxes alongside Gmail and Outlook", () => {
    expect(admin).toMatch(/liveMailboxes\(\)\.eq\("provider", "imap"\)/);
    expect(admin).toMatch(/label="Yahoo"/);
  });

  /**
   * The whole point of the credentials table is that the Worker cannot read
   * it. An admin page that tried would 500, and worse, would mean someone
   * had granted it access.
   */
  it("never reads the credentials table", () => {
    expect(admin).toContain("imap_poll_state");
    expect(admin).not.toContain("imap_credentials");
  });
});
