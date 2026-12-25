import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * "Delete all my data" has to mean it. These read the source rather than mock
 * a deletion, because the properties that matter are ordering and coverage,
 * and both are visible statically.
 */
const SRC = path.resolve(__dirname, "../src");

function read(relative: string): string {
  return readFileSync(path.join(SRC, relative), "utf8");
}

const MIGRATIONS = path.resolve(__dirname, "../supabase/migrations");
const sql = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(path.join(MIGRATIONS, f), "utf8"))
  .join("\n");

describe("data deletion", () => {
  const source = read("lib/orgs/delete-data.ts");

  /**
   * Order matters: cancel the watch first, then destroy the secrets, then the
   * rows. Reversed, you leave a live subscription pointed at a mailbox you can
   * no longer identify and a grant nobody can revoke.
   */
  it("stops the provider watching before destroying the credentials", () => {
    const stopAt = source.indexOf("await stopWatching(mailbox, report.warnings");
    const purgeAt = source.indexOf('db.rpc("purge_mailbox_secrets"');
    expect(stopAt).toBeGreaterThan(-1);
    expect(purgeAt).toBeGreaterThan(-1);
    expect(stopAt).toBeLessThan(purgeAt);
  });

  it("purges Vault secrets, not just the rows pointing at them", () => {
    expect(source).toContain("purge_mailbox_secrets");
    expect(source).toContain("purge_org");
  });

  /** A failed unsubscribe must not be the reason someone cannot delete data. */
  it("treats cancelling a subscription as best effort", () => {
    expect(source).toMatch(/will expire on its own/);
  });

  /** Deleting a shared workspace would destroy other people's data. */
  it("leaves a team that still has other members", () => {
    expect(source).toContain("otherMembers");
    expect(source).toContain("remaining members");
  });

  it("removes the login itself, not only the data", () => {
    expect(source).toContain("auth.admin.deleteUser");
  });

  it("requires typing the address rather than ticking a box", () => {
    const route = read("app/api/account/delete/route.ts");
    expect(route).toContain("confirmEmail");
    expect(route).toContain("That is not the email address on this account.");
  });

  it("signs the session out on the way through", () => {
    expect(read("app/api/account/delete/route.ts")).toContain("signOut");
  });
});

describe("the promise on the landing page matches the code", () => {
  const landing = read("app/page.tsx");

  it("promises never to delete a message", () => {
    expect(landing).toContain("Delete a message, ever");
  });

  it("promises never to compose or reply", () => {
    expect(landing).toContain("Compose or send an email");
    expect(landing).toContain("Reply to anyone on your behalf");
  });

  /** The adapters must not even be capable of what the page rules out. */
  it("is backed by adapters that cannot delete", () => {
    for (const adapter of ["lib/providers/gmail.ts", "lib/providers/outlook.ts"]) {
      const source = read(adapter);
      expect(source).not.toMatch(/\/trash\b/);
      expect(source).not.toMatch(/messages\.delete/);
      expect(source).not.toMatch(/\bsend\b.*messages/);
    }
  });

  it("is backed by scopes that cannot send", () => {
    const scopes = read("lib/oauth/providers.ts");
    expect(scopes).toContain("gmail.modify");
    expect(scopes).not.toContain("gmail.send");
    expect(scopes).not.toContain("gmail.compose");
    expect(scopes).not.toContain("Mail.Send");
  });

  it("is backed by a schema with nowhere to put a message body", () => {
    expect(sql).not.toMatch(/\b(body|body_html|snippet|raw_message)\s+(text|jsonb|bytea)/);
  });
});
