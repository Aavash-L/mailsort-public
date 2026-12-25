import { describe, it, beforeAll } from "vitest";
import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { GmailAdapter } from "@/lib/providers/gmail";
import { classifyWithModel } from "@/lib/classification/classifier";
import { subjectFromMetadata } from "@/lib/classification/types";
import type { ClassificationSubject } from "@/lib/classification/types";
import type { Mailbox, OAuthTokenRow } from "@/lib/db/types";

/**
 * Not an assertion suite — a readout. Writes what the classifier decides about
 * real mail so a human can sanity-check its judgement. Senders are reduced to
 * their domain and subjects are never printed.
 */
const LIVE = process.env.MAILSORT_LIVE === "1" && !!process.env.ANTHROPIC_API_KEY;
const OUT = process.env.MAILSORT_READOUT ?? "/tmp/mailsort-readout.txt";

const FOLDERS = [
  "Receipts", "Travel", "Bills", "Newsletters",
  "Shopping", "Personal", "Work",
];
// The pipeline owns the Review destination; the model is never offered it,
// so it is deliberately absent from the list below.

describe.skipIf(!LIVE)("classifier readout", () => {
  let subjects: ClassificationSubject[] = [];

  beforeAll(async () => {
    const db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SECRET_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const { data } = await db.from("mailboxes").select("*")
      .eq("provider", "gmail").eq("status", "active").limit(1).returns<Mailbox[]>();
    const mailbox = data![0]!;
    const { data: tokenRow } = await db.from("oauth_tokens").select("*")
      .eq("mailbox_id", mailbox.id).single<OAuthTokenRow>();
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
    const { access_token } = (await res.json()) as { access_token: string };
    const gmail = new GmailAdapter({
      mailboxId: mailbox.id,
      getAccessToken: async () => access_token,
    });
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const page = await gmail.listMessages({ since, pageSize: 20 });
    const metadata = await gmail.getMessageMetadata(
      page.messages.map((m) => m.id),
      { includeBodyPreview: true },
    );
    subjects = metadata.map((m) => ({
      ...subjectFromMetadata(m),
      bodyPreview: m.bodyPreview ?? null,
    }));
  }, 120_000);

  it("writes decisions for a human to sanity-check", async () => {
    const results = await Promise.all(
      subjects.map(async (subject) => ({
        domain: subject.senderDomain,
        result: await classifyWithModel({
          subject,
          folderPaths: FOLDERS,
          approvedRoots: FOLDERS,
        }),
      })),
    );

    const rows = [
      "",
      "    sender domain                folder         conf  reason",
      "    " + "-".repeat(84),
    ];
    for (const { domain, result } of results) {
      const folder = result.folder || "(leave alone)";
      const flag = result.confidence >= 0.85 ? " " : "!";
      rows.push(
        `  ${flag} ${domain.padEnd(27).slice(0, 27)} ${folder.padEnd(14).slice(0, 14)} ` +
          `${result.confidence.toFixed(2)}  ${result.reason.slice(0, 58)}`,
      );
    }
    const auto = results.filter((r) => r.result.confidence >= 0.85).length;
    rows.push(
      "",
      `    ${auto}/${results.length} filed automatically, ${results.length - auto} to Review  (! = review)`,
      "",
    );
    writeFileSync(OUT, rows.join("\n"));
  }, 180_000);
});
