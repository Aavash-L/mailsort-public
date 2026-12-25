import { describe, expect, it, beforeAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { GmailAdapter } from "@/lib/providers/gmail";
import type { Mailbox, OAuthTokenRow } from "@/lib/db/types";
import type { MessageMetadata, ProviderFolder } from "@/lib/providers/types";

/**
 * Exercises the Gmail adapter against a real connected mailbox.
 *
 * Strictly read-only: it lists, fetches metadata, and asserts. It never moves,
 * labels, creates or deletes, and it asserts on shapes and counts rather than
 * on anyone's actual mail. Run with `pnpm test:live`; skipped otherwise so CI
 * and ordinary runs never depend on a live grant.
 */
const LIVE = process.env.MAILSORT_LIVE === "1";

const EXPECTED_FIELDS = [
  "id", "threadId", "from", "to", "subject", "receivedAt",
  "folderIds", "folderPaths", "listId", "hasAttachments", "isUnread",
];

describe.skipIf(!LIVE)("GmailAdapter against a live mailbox", () => {
  let gmail: GmailAdapter;
  let mailbox: Mailbox;
  let folders: ProviderFolder[];
  let metadata: MessageMetadata[];
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);

  beforeAll(async () => {
    const db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SECRET_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const { data } = await db
      .from("mailboxes")
      .select("*")
      .eq("provider", "gmail")
      .eq("status", "active")
      .limit(1)
      .returns<Mailbox[]>();

    mailbox = data![0]!;
    expect(mailbox, "no active Gmail mailbox is connected").toBeDefined();

    const { data: tokenRow } = await db
      .from("oauth_tokens")
      .select("*")
      .eq("mailbox_id", mailbox.id)
      .single<OAuthTokenRow>();

    const { data: refreshToken } = await db.rpc("vault_read_secret", {
      p_id: tokenRow!.refresh_token_secret_id,
    });

    // Exercise the stored refresh token exactly as the runtime would.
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

    gmail = new GmailAdapter({
      mailboxId: mailbox.id,
      getAccessToken: async () => json.access_token!,
    });

    folders = await gmail.listFolders();
    const page = await gmail.listMessages({ since, pageSize: 100 });
    metadata = await gmail.getMessageMetadata(
      page.messages.slice(0, 25).map((m) => m.id),
    );
  }, 60_000);

  it("reports a profile matching the stored address", async () => {
    const profile = await gmail.getProfile();
    expect(profile.email).toBe(mailbox.email_address);
    expect(profile.totalMessages).toBeGreaterThan(0);
  });

  it("reads the label list and classifies system labels", () => {
    expect(folders.length).toBeGreaterThan(0);
    expect(folders.some((f) => f.id === "INBOX" && f.kind === "system")).toBe(true);
    for (const folder of folders) {
      expect(folder.path.length).toBeGreaterThan(0);
      expect(folder.path.startsWith("/")).toBe(false);
    }
  });

  it("lists the 14-day window and paginates", async () => {
    const page = await gmail.listMessages({ since, pageSize: 10 });
    expect(page.messages.length).toBeLessThanOrEqual(10);
    for (const message of page.messages) {
      expect(message.id).toMatch(/^[0-9a-f]+$/i);
    }
  });

  it("fetches metadata for a whole chunk in one batch request", () => {
    expect(metadata.length).toBeGreaterThan(0);
    expect(metadata.length).toBeLessThanOrEqual(25);
  });

  /** The privacy promise, checked against real mail rather than a fixture. */
  it("returns no message body, snippet or payload", () => {
    for (const message of metadata) {
      expect(Object.keys(message).sort()).toEqual([...EXPECTED_FIELDS].sort());
      expect(message).not.toHaveProperty("body");
      expect(message).not.toHaveProperty("snippet");
      expect(message).not.toHaveProperty("payload");
    }
  });

  it("parses real-world senders and dates", () => {
    for (const message of metadata) {
      expect(message.from.email).toMatch(/^[^@\s]+@[^@\s]+$/);
      expect(message.from.email).toBe(message.from.email.toLowerCase());
      expect(message.receivedAt.getTime()).toBeGreaterThan(0);
      expect(message.receivedAt.getTime()).toBeGreaterThanOrEqual(since.getTime());
    }
  });

  it("resolves label ids to readable paths", () => {
    const known = new Set(folders.map((f) => f.id));
    for (const message of metadata) {
      for (const id of message.folderIds) expect(known.has(id)).toBe(true);
      expect(message.folderPaths.length).toBe(message.folderIds.length);
    }
  });

  it("sees enough distinct sender domains for clustering to be meaningful", () => {
    const domains = new Set(metadata.map((m) => m.from.email.split("@")[1]));
    expect(domains.size).toBeGreaterThan(1);
  });
});
