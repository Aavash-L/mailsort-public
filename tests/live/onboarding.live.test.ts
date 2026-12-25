import { describe, expect, it, beforeAll } from "vitest";
import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { GmailAdapter } from "@/lib/providers/gmail";
import { scanMailbox } from "@/lib/onboarding/scan";
import { draftPlan, editPlan } from "@/lib/onboarding/chat";
import { validatePlan, planFolderPaths, classifiablePaths } from "@/lib/onboarding/plan";
import type { ScanResult } from "@/lib/onboarding/scan";
import type { OrganizationPlan } from "@/lib/onboarding/plan";
import type { Mailbox, OAuthTokenRow } from "@/lib/db/types";

/**
 * The whole onboarding flow against a real mailbox, short of confirming.
 * Scans, drafts a plan, then applies a plain-English edit. Read-only: no
 * folder is created and no message is moved.
 */
const LIVE = process.env.MAILSORT_LIVE === "1" && !!process.env.ANTHROPIC_API_KEY;
const OUT = process.env.MAILSORT_READOUT ?? "/tmp/mailsort-onboarding.txt";

describe.skipIf(!LIVE)("onboarding against a live mailbox", () => {
  let scan: ScanResult;
  let address: string;
  let drafted: { reply: string; plan: OrganizationPlan };

  beforeAll(async () => {
    const db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SECRET_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const { data } = await db.from("mailboxes").select("*")
      .eq("provider", "gmail").eq("status", "active").limit(1).returns<Mailbox[]>();
    const mailbox = data![0]!;
    address = mailbox.email_address;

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

    scan = await scanMailbox(gmail, { cap: 200 });
    drafted = await draftPlan({ scan, mailboxAddress: address });
  }, 300_000);

  it("scans real mail into usable clusters", () => {
    expect(scan.messagesScanned).toBeGreaterThan(0);
    expect(scan.clusters.length).toBeGreaterThan(1);
    for (const cluster of scan.clusters) {
      expect(cluster.count).toBeGreaterThan(0);
      expect(cluster.senders.length).toBeGreaterThan(0);
    }
  });

  it("drafts a structurally valid plan", () => {
    const errors = validatePlan(drafted.plan).filter((p) => p.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
    expect(drafted.plan.folders.length).toBeGreaterThanOrEqual(3);
    expect(drafted.reply.length).toBeGreaterThan(0);
  });

  it("never lists the review folder as a category", () => {
    expect(classifiablePaths(drafted.plan)).not.toContain(drafted.plan.review_folder);
    expect(planFolderPaths(drafted.plan)).toContain(drafted.plan.review_folder);
  });

  it("grounds every rule in a folder it also creates", () => {
    const paths = planFolderPaths(drafted.plan).map((p) => p.toLowerCase());
    for (const rule of drafted.plan.rules) {
      expect(paths).toContain(rule.folder_path.toLowerCase());
    }
  });

  it("applies a plain-English edit and keeps the plan valid", async () => {
    const edited = await editPlan({
      scan,
      mailboxAddress: address,
      plan: drafted.plan,
      history: [{ role: "assistant", content: drafted.reply, at: new Date().toISOString() }],
      message: "Add a folder called Job Alerts for recruiter and job board email.",
    });

    const errors = validatePlan(edited.plan).filter((p) => p.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);

    const paths = edited.plan.folders.map((f) => f.path.toLowerCase());
    expect(paths.some((p) => p.includes("job"))).toBe(true);

    const rows = [
      "",
      `  mailbox: ${address}`,
      `  scanned: ${scan.messagesScanned} messages, ${scan.clusters.length} domains`,
      "",
      "  --- drafted plan " + "-".repeat(60),
      `  template: ${drafted.plan.template}`,
      `  ${drafted.plan.summary}`,
      "",
      ...drafted.plan.folders.map((f) => `    ${f.path.padEnd(24)} ${f.description}`),
      `    ${(drafted.plan.review_folder + " (review)").padEnd(24)} uncertain mail`,
      "",
      ...(drafted.plan.rules.length
        ? ["  rules:", ...drafted.plan.rules.map((r) => `    ${r.name} -> ${r.folder_path}`), ""]
        : ["  rules: none", ""]),
      "  --- after the edit " + "-".repeat(58),
      `  ${edited.reply}`,
      "",
      ...edited.plan.folders.map((f) => `    ${f.path}`),
      "",
    ];
    writeFileSync(OUT, rows.join("\n"));
  }, 300_000);
});
