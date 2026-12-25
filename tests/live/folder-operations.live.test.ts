import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { GmailAdapter } from "@/lib/providers/gmail";
import { proposeRuleChange } from "@/lib/rules/editor";
import { comparablePath } from "@/lib/providers/path";
import type { Mailbox, OAuthTokenRow } from "@/lib/db/types";

/**
 * Creating, renaming and removing folders against a real Gmail account.
 *
 * Writes, unlike the read-only adapter suite — but only to labels it makes
 * itself, under one prefix, and it removes them again. It never touches a
 * label a person made, and a Gmail label carries no mail of its own, so a
 * failed run leaves at worst an empty test label behind.
 */
const LIVE = process.env.MAILSORT_LIVE === "1";
const PREFIX = `Mailsort Test ${Date.now()}`;

const db = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

async function liveGmail(mailbox: Mailbox): Promise<GmailAdapter> {
  const { data: tokenRow } = await db
    .from("oauth_tokens")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .single<OAuthTokenRow>();

  const { data: refreshToken } = await db.rpc("vault_read_secret", {
    p_id: tokenRow!.refresh_token_secret_id,
  });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: String(refreshToken),
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
  });
  const json = (await res.json()) as { access_token?: string };
  expect(json.access_token, "the stored refresh token no longer works").toBeTruthy();

  return new GmailAdapter({
    mailboxId: mailbox.id,
    getAccessToken: async () => json.access_token!,
  });
}

describe.skipIf(!LIVE)("folder operations against live Gmail", () => {
  let gmail: GmailAdapter;
  let mailbox: Mailbox;
  const created: string[] = [];

  beforeAll(async () => {
    const { data } = await db
      .from("mailboxes")
      .select("*")
      .eq("provider", "gmail")
      .eq("status", "active")
      .limit(1)
      .returns<Mailbox[]>();
    mailbox = data![0]!;
    expect(mailbox, "no active Gmail mailbox is connected").toBeDefined();
    gmail = await liveGmail(mailbox);
  }, 60_000);

  afterAll(async () => {
    // Whatever the assertions did, the account goes back how it was found.
    if (!gmail) return;
    const folders = await gmail.listFolders();
    for (const folder of folders) {
      if (!folder.path.startsWith("Mailsort Test ")) continue;
      await gmail.deleteFolder(folder.id).catch(() => {});
    }
  }, 60_000);

  it("creates a nested label, ancestors and all", async () => {
    const child = await gmail.createFolder(`${PREFIX}/Nested`);
    created.push(child.id);

    expect(child.path).toBe(`${PREFIX}/Nested`);

    const paths = (await gmail.listFolders()).map((f) => f.path);
    expect(paths, "the parent has to exist for the child to nest").toContain(PREFIX);
    expect(paths).toContain(`${PREFIX}/Nested`);
  }, 60_000);

  it("is safe to call again for a label that already exists", async () => {
    const again = await gmail.createFolder(`${PREFIX}/Nested`);
    expect(again.path).toBe(`${PREFIX}/Nested`);
  }, 60_000);

  it("renames a label, keeping its id", async () => {
    const before = (await gmail.listFolders()).find(
      (f) => f.path === `${PREFIX}/Nested`,
    )!;

    const renamed = await gmail.renameFolder(before.id, `${PREFIX}/Renamed`);
    expect(renamed.id).toBe(before.id);
    expect(renamed.path).toBe(`${PREFIX}/Renamed`);

    const paths = (await gmail.listFolders()).map((f) => f.path);
    expect(paths).toContain(`${PREFIX}/Renamed`);
    expect(paths).not.toContain(`${PREFIX}/Nested`);
  }, 60_000);

  it("re-parents a label when the new path has different ancestors", async () => {
    const before = (await gmail.listFolders()).find(
      (f) => f.path === `${PREFIX}/Renamed`,
    )!;

    const moved = await gmail.renameFolder(before.id, `${PREFIX} Moved/Renamed`);
    expect(moved.path).toBe(`${PREFIX} Moved/Renamed`);

    // Move it back so the rest of the suite reads normally.
    await gmail.renameFolder(moved.id, `${PREFIX}/Renamed`);
  }, 60_000);

  it("refuses to delete one of Gmail's own labels", async () => {
    const inbox = (await gmail.listFolders()).find(
      (f) => comparablePath(f.path) === "inbox",
    )!;
    await expect(gmail.deleteFolder(inbox.id)).rejects.toThrow();
  }, 60_000);

  it("deletes a label it made", async () => {
    const target = (await gmail.listFolders()).find(
      (f) => f.path === `${PREFIX}/Renamed`,
    )!;

    await gmail.deleteFolder(target.id);

    const paths = (await gmail.listFolders()).map((f) => f.path);
    expect(paths).not.toContain(`${PREFIX}/Renamed`);
  }, 60_000);
});

describe.skipIf(!LIVE || !process.env.ANTHROPIC_API_KEY)(
  "reading folder instructions",
  () => {
    let mailbox: Mailbox;

    beforeAll(async () => {
      const { data } = await db
        .from("mailboxes")
        .select("*")
        .eq("provider", "gmail")
        .eq("status", "active")
        .limit(1)
        .returns<Mailbox[]>();
      mailbox = data![0]!;
    }, 60_000);

    it("hears a rename as a rename, not as a new folder", async () => {
      const folders = await db
        .from("folders")
        .select("path,kind")
        .eq("mailbox_id", mailbox.id)
        .eq("kind", "managed")
        .returns<Array<{ path: string }>>();
      const existing = folders.data![0]!.path;

      const proposal = await proposeRuleChange({
        mailbox,
        instruction: `Rename ${existing} to Archive Pile.`,
      });

      const ops = proposal.folder_operations;
      expect(ops.length).toBe(1);
      expect(ops[0]!.op).toBe("rename");
      expect(comparablePath(ops[0]!.path)).toBe(comparablePath(existing));
      expect(ops[0]!.new_path.toLowerCase()).toContain("archive pile");
      // Renaming carries the rules along, so re-creating or deleting any of
      // them is the model doing work that would come out as duplicates.
      expect(proposal.create.length).toBe(0);
      expect(proposal.delete_rule_names.length).toBe(0);
    }, 180_000);

    /**
     * The sentence people are most likely to regret. The reply has to say the
     * mail survives, because "delete the folder" reads as "delete the mail".
     */
    it("says where the mail goes when asked to delete a folder", async () => {
      const folders = await db
        .from("folders")
        .select("path")
        .eq("mailbox_id", mailbox.id)
        .eq("kind", "managed")
        .returns<Array<{ path: string }>>();
      const existing = folders.data![0]!.path;

      const proposal = await proposeRuleChange({
        mailbox,
        instruction: `Delete ${existing}, I don't need it.`,
      });

      const ops = proposal.folder_operations;
      expect(ops.length).toBe(1);
      expect(ops[0]!.op).toBe("remove");
      expect(comparablePath(ops[0]!.path)).toBe(comparablePath(existing));
      expect(proposal.reply.toLowerCase()).toMatch(
        /inbox|moved|not delete|isn't deleted|is not deleted|keep/,
      );
    }, 180_000);

    /**
     * "I don't want this sorted at all." The answer is a rule that does
     * nothing — not a folder called Inbox, and not silence.
     */
    it("hears \"leave it in my inbox\" as a rule that files nothing", async () => {
      const proposal = await proposeRuleChange({
        mailbox,
        instruction:
          "Don't sort anything from doordash.com — leave it in my inbox.",
      });

      expect(proposal.create.length).toBe(1);
      expect(proposal.create[0]!.action).toBe("leave_in_inbox");
      // Inventing a folder to hold "unsorted" mail defeats the whole request.
      expect(proposal.folder_operations.length).toBe(0);
      expect(
        proposal.create[0]!.conditions.some((c) =>
          String(c.value).toLowerCase().includes("doordash"),
        ),
      ).toBe(true);
    }, 180_000);

    /** Not wanting the inbox emptied at all is the switch, not a rule. */
    it("points a whole-mailbox request at the setting instead", async () => {
      const proposal = await proposeRuleChange({
        mailbox,
        instruction:
          "I don't want anything archived out of my inbox. Label it but leave everything where it is.",
      });

      expect(proposal.create.length).toBe(0);
      expect(proposal.folder_operations.length).toBe(0);
      expect(proposal.reply.toLowerCase()).toMatch(/inbox/);
    }, 180_000);

    it("refuses to remove the review folder", async () => {
      const proposal = await proposeRuleChange({
        mailbox,
        instruction: "Delete the Review folder.",
      });
      expect(proposal.folder_operations.length).toBe(0);
      expect(proposal.reply.length).toBeGreaterThan(0);
    }, 180_000);

    it("will not exceed the folders the plan allows", async () => {
      const proposal = await proposeRuleChange({
        mailbox,
        instruction: "Make me twelve new folders, one per month of the year.",
        maxFolders: 3,
      });
      expect(
        proposal.folder_operations.filter((o) => o.op === "create").length,
      ).toBe(0);
    }, 180_000);
  },
);
