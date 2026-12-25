import { describe, expect, it, beforeAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { GmailAdapter } from "@/lib/providers/gmail";
import { classifyWithModel } from "@/lib/classification/classifier";
import { classifyMessage } from "@/lib/classification/pipeline";
import { subjectFromMetadata } from "@/lib/classification/types";
import type { ClassificationSubject } from "@/lib/classification/types";
import type { Mailbox, OAuthTokenRow } from "@/lib/db/types";

/**
 * Runs the real classifier over real mail from the connected mailbox.
 *
 * Read-only: it classifies and asserts, and never moves, labels or creates
 * anything. Assertions are about the shape and sanity of decisions, not about
 * anyone's actual mail. Needs MAILSORT_LIVE=1 and an ANTHROPIC_API_KEY.
 */
const LIVE = process.env.MAILSORT_LIVE === "1" && !!process.env.ANTHROPIC_API_KEY;

const FOLDERS = [
  "Receipts",
  "Travel",
  "Bills",
  "Newsletters",
  "Shopping",
  "Personal",
  "Work",
];
/** The pipeline owns this destination; the model is never offered it. */
const REVIEW = "Review";

describe.skipIf(!LIVE)("classification against live mail", () => {
  let subjects: ClassificationSubject[] = [];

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
    const mailbox = data![0]!;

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
    const { access_token } = (await res.json()) as { access_token: string };

    const gmail = new GmailAdapter({
      mailboxId: mailbox.id,
      getAccessToken: async () => access_token,
    });

    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const page = await gmail.listMessages({ since, pageSize: 12 });
    const metadata = await gmail.getMessageMetadata(
      page.messages.map((m) => m.id),
      { includeBodyPreview: true },
    );
    subjects = metadata.map((m) => ({
      ...subjectFromMetadata(m),
      bodyPreview: m.bodyPreview ?? null,
    }));
    expect(subjects.length).toBeGreaterThan(0);
  }, 120_000);

  it("returns a valid, in-range classification for every message", async () => {
    const results = await Promise.all(
      subjects.slice(0, 8).map((subject) =>
        classifyWithModel({
          subject,
          folderPaths: FOLDERS,
          approvedRoots: FOLDERS,
        }),
      ),
    );

    for (const result of results) {
      expect(result.confidence).toBeGreaterThanOrEqual(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
      expect(typeof result.reason).toBe("string");
      expect(result.reason.length).toBeGreaterThan(0);
      // Either an offered folder, a new path under an approved root, or a
      // deliberate "nothing fits".
      if (result.folder) {
        const known = FOLDERS.includes(result.folder);
        const nested = FOLDERS.some((f) => result.folder.startsWith(`${f}/`));
        expect(known || nested || result.create_new_folder).toBe(true);
      }
    }
  }, 120_000);

  it("never routes real mail to a folder outside the approved structure", async () => {
    const outcomes = await Promise.all(
      subjects.slice(0, 8).map((subject) =>
        classifyMessage(
          subject,
          {
            mailboxId: "live",
            orgId: "live",
            folderPaths: [...FOLDERS, REVIEW],
            rules: [],
            confidenceThreshold: 0.85,
            autoCreateFolders: true,
            reviewFolderPath: REVIEW,
          },
          {
            lookupSender: async () => null,
            classify: (params) => classifyWithModel(params),
            countObservations: async () => 0,
          },
        ),
      ),
    );

    for (const outcome of outcomes) {
      if (!outcome.folderPath) continue;
      // Review is a legitimate destination the pipeline picks for itself.
      const inStructure =
        outcome.folderPath === REVIEW ||
        FOLDERS.includes(outcome.folderPath) ||
        FOLDERS.some((f) => outcome.folderPath!.startsWith(`${f}/`));
      expect(inStructure, `unexpected folder ${outcome.folderPath}`).toBe(true);
    }

    // With no prior sightings, nothing may be filed into a brand new folder.
    expect(outcomes.every((o) => o.createNewFolder === false)).toBe(true);
  }, 120_000);

  it("puts low-confidence mail into Review rather than guessing", async () => {
    const outcomes = await Promise.all(
      subjects.slice(0, 8).map((subject) =>
        classifyMessage(
          subject,
          {
            mailboxId: "live",
            orgId: "live",
            folderPaths: [...FOLDERS, REVIEW],
            rules: [],
            // Nothing should clear this bar, so everything must land in Review.
            confidenceThreshold: 1.01,
            autoCreateFolders: false,
            reviewFolderPath: REVIEW,
          },
          {
            lookupSender: async () => null,
            classify: (params) => classifyWithModel(params),
            countObservations: async () => 0,
          },
        ),
      ),
    );

    for (const outcome of outcomes) {
      if (outcome.folderPath === null) continue;
      expect(outcome.folderPath).toBe(REVIEW);
      expect(outcome.needsReview).toBe(true);
    }
  }, 120_000);
});
