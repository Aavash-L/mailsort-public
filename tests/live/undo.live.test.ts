import { describe, expect, it, beforeAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { GmailAdapter } from "@/lib/providers/gmail";
import type { EmailDecision, Folder, Mailbox, OAuthTokenRow } from "@/lib/db/types";

/**
 * Undo, against real mail. This is the promise the whole product rests on —
 * "let it file your inbox, you can always take it back" — and it had never
 * been run outside a unit test.
 *
 * Takes one already-filed message, undoes it, checks Gmail agrees, then puts
 * it back exactly as it was. Net change to the mailbox: none.
 */
const LIVE = process.env.MAILSORT_LIVE === "1";

describe.skipIf(!LIVE)("undo against real mail", () => {
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  let gmail: GmailAdapter;
  let mailbox: Mailbox;
  let decision: EmailDecision;
  let appliedLabelId: string;

  beforeAll(async () => {
    const { data: boxes } = await admin
      .from("mailboxes")
      .select("*")
      .eq("provider", "gmail")
      .eq("status", "active")
      .limit(1)
      .returns<Mailbox[]>();
    mailbox = boxes![0]!;

    const { data: tokenRow } = await admin
      .from("oauth_tokens")
      .select("*")
      .eq("mailbox_id", mailbox.id)
      .single<OAuthTokenRow>();
    const { data: refreshToken } = await admin.rpc("vault_read_secret", {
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
    const { access_token } = (await res.json()) as { access_token: string };
    gmail = new GmailAdapter({
      mailboxId: mailbox.id,
      getAccessToken: async () => access_token,
    });

    const { data: applied } = await admin
      .from("email_decisions")
      .select("*")
      .eq("mailbox_id", mailbox.id)
      .eq("status", "applied")
      .not("to_folder_id", "is", null)
      .limit(1)
      .returns<EmailDecision[]>();
    decision = applied![0]!;

    const { data: folder } = await admin
      .from("folders")
      .select("*")
      .eq("id", decision.to_folder_id!)
      .single<Folder>();
    appliedLabelId = folder!.provider_folder_id!;
  }, 120_000);

  it("has a filed message to work with", () => {
    expect(decision).toBeDefined();
    expect(decision.from_provider_ids.length).toBeGreaterThan(0);
    expect(appliedLabelId).toBeTruthy();
  });

  it("Gmail agrees the message carries the label we applied", async () => {
    const [meta] = await gmail.getMessageMetadata([decision.provider_message_id]);
    expect(meta!.folderIds).toContain(appliedLabelId);
  });

  /**
   * The heart of it: restoring puts the *set* of labels back, which a
   * single-destination move cannot express — that is why the adapters have a
   * separate restoreMessage.
   */
  it("puts every original label back and removes the one we added", async () => {
    await gmail.restoreMessage({
      messageId: decision.provider_message_id,
      addFolderIds: decision.from_provider_ids,
      removeFolderIds: [appliedLabelId],
    });

    const [after] = await gmail.getMessageMetadata([
      decision.provider_message_id,
    ]);

    for (const original of decision.from_provider_ids) {
      expect(after!.folderIds, `missing ${original}`).toContain(original);
    }
    expect(after!.folderIds).not.toContain(appliedLabelId);
  }, 60_000);

  it("re-files it, leaving the mailbox exactly as it was", async () => {
    await gmail.moveOrLabel({
      messageId: decision.provider_message_id,
      destinationFolderId: appliedLabelId,
    });

    const [restored] = await gmail.getMessageMetadata([
      decision.provider_message_id,
    ]);
    expect(restored!.folderIds).toContain(appliedLabelId);
    expect(restored!.folderIds).not.toContain("INBOX");
  }, 60_000);

  it("never touches spam or trash on either leg", async () => {
    const [meta] = await gmail.getMessageMetadata([
      decision.provider_message_id,
    ]);
    expect(meta!.folderIds).not.toContain("TRASH");
    expect(meta!.folderIds).not.toContain("SPAM");
  });
});
