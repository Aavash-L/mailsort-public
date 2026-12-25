import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { anthropicApiKey } from "@/lib/env";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { CLASSIFIER_MODEL } from "@/lib/classification/classifier";
import { SpendCeilingError, withSpendCeiling } from "@/lib/billing/ai-ceiling";
import { domainOf } from "@/lib/classification/types";
import type { MailAdapter } from "@/lib/providers/types";
import type { Folder, Mailbox } from "@/lib/db/types";

/**
 * What does this folder actually hold?
 *
 * A folder's name is a poor guide on its own — "Ops", "Stuff 2", a client's
 * initials. So each folder is read the way a person would read it: glance at
 * the mail already filed there and say what belongs. That line, and the
 * domains actually seen, then go to the classifier, which can match a new
 * message against the folder's contents rather than its name.
 *
 * Metadata only: sender, domain, subject. No bodies are fetched — not even
 * the preview the classifier is allowed to see — and nothing sampled is
 * stored beyond the domain list.
 */

/** The cap from the brief: enough to see a pattern, cheap enough to ignore. */
export const SAMPLE_SIZE = 20;

/** Re-read a folder at most this often; contents drift slowly. */
export const PROFILE_TTL_DAYS = 30;

/**
 * Folders read in one background run.
 *
 * A mailbox with three hundred folders would otherwise be three hundred model
 * calls the first time it connects. The busiest thirty cover almost all the
 * mail that will actually be filed; the rest are read later, a run at a time,
 * when the sweep comes round again.
 */
export const PROFILES_PER_RUN = 30;

export const folderProfileSchema = z.object({
  description: z
    .string()
    .describe(
      "One line, under 120 characters, saying what belongs in this folder. " +
        "Write it as the user would read it: 'invoices and receipts from " +
        "software vendors'. No preamble.",
    ),
});

export interface FolderProfile {
  folderId: string;
  description: string;
  topDomains: string[];
  sampleCount: number;
}

let cachedClient: Anthropic | null = null;

function clientFor(client?: Anthropic): Anthropic {
  if (client) return client;
  if (!cachedClient) cachedClient = new Anthropic({ apiKey: anthropicApiKey() });
  return cachedClient;
}

export interface ProfileDeps {
  client?: Anthropic;
  adapter?: MailAdapter;
  now?: () => Date;
  /** Whose spend this profiling is charged against. */
  spend?: { orgId: string; mailboxId?: string | null };
}

/**
 * Profiles the folders of one mailbox that have no fresh reading.
 *
 * Empty folders are skipped: there is nothing to learn from them, and a
 * guessed description is worse than none. A folder the person has corrected
 * themselves is never overwritten.
 */
export async function profileMailboxFolders(
  mailbox: Mailbox,
  deps: ProfileDeps = {},
): Promise<{ profiled: number; skipped: number }> {
  const db = createAdminSupabase();
  const adapter = deps.adapter ?? adapterForMailbox(mailbox);
  const now = deps.now?.() ?? new Date();

  const [{ data: folders }, { data: profiles }] = await Promise.all([
    db
      .from("folders")
      .select("*")
      .eq("mailbox_id", mailbox.id)
      .eq("is_active", true)
      .returns<Folder[]>(),
    db
      .from("folder_profiles")
      .select("folder_id,learned_at,confirmed_by_user")
      .eq("mailbox_id", mailbox.id)
      .returns<Array<{ folder_id: string; learned_at: string; confirmed_by_user: boolean }>>(),
  ]);

  const known = new Map((profiles ?? []).map((row) => [row.folder_id, row]));
  const stale = now.getTime() - PROFILE_TTL_DAYS * 86_400_000;

  const wanted = (folders ?? [])
    .filter((folder) => folder.kind !== "system" && folder.kind !== "review")
    // Busiest first: a folder with a thousand messages in it is one the
    // classifier will be asked about, and an empty one teaches nothing.
    .sort((a, b) => (b.message_count ?? 0) - (a.message_count ?? 0))
    .filter((folder) => {
      const profile = known.get(folder.id);
      if (!profile) return true;
      // Their words, not ours: never overwrite a correction.
      if (profile.confirmed_by_user) return false;
      return Date.parse(profile.learned_at) < stale;
    })
    .slice(0, PROFILES_PER_RUN);

  let profiled = 0;
  let skipped = 0;

  for (const folder of wanted) {
    try {
      const profile = await profileFolder(folder, {
        ...deps,
        adapter,
        spend: deps.spend ?? { orgId: mailbox.org_id, mailboxId: mailbox.id },
      });
      if (!profile) {
        skipped++;
        continue;
      }
      await saveProfile(mailbox, profile);
      profiled++;
    } catch (error) {
      // The daily spend ceiling stops the run rather than failing it: the
      // folders already read keep their descriptions, and the rest are
      // picked up tomorrow.
      if (error instanceof SpendCeilingError) {
        console.warn("[folder profile] stopped at the spend ceiling", mailbox.id);
        break;
      }
      // One unreadable folder must not stop the rest; it is simply left
      // unprofiled and picked up on the next run.
      skipped++;
      console.error(
        "[folder profile] failed",
        mailbox.id,
        folder.path,
        error instanceof Error ? error.message : error,
      );
    }
  }

  return { profiled, skipped };
}

/** Reads one folder and writes down what it is for. Null when it is empty. */
export async function profileFolder(
  folder: Pick<Folder, "id" | "path" | "provider_folder_id">,
  deps: ProfileDeps = {},
): Promise<FolderProfile | null> {
  if (!folder.provider_folder_id || !deps.adapter) return null;

  const page = await deps.adapter.listMessages({
    folderId: folder.provider_folder_id,
    pageSize: SAMPLE_SIZE,
    includeMetadata: true,
  });

  const missing = page.messages.filter((m) => !m.metadata).map((m) => m.id);
  const fetched = missing.length
    ? // Deliberately no includeBodyPreview: profiling reads headers only.
      await deps.adapter.getMessageMetadata(missing.slice(0, SAMPLE_SIZE))
    : [];
  const byId = new Map(fetched.map((m) => [m.id, m]));

  const sample = page.messages
    .map((ref) => ref.metadata ?? byId.get(ref.id))
    .filter((m): m is NonNullable<typeof m> => Boolean(m))
    .slice(0, SAMPLE_SIZE);

  if (sample.length === 0) return null;

  const counts = new Map<string, number>();
  for (const message of sample) {
    const domain = domainOf(message.from.email);
    if (domain) counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  const topDomains = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([domain]) => domain);

  const lines = sample
    .slice(0, SAMPLE_SIZE)
    .map((message) => `- ${message.from.email} — ${message.subject ?? "(no subject)"}`)
    .join("\n");

  const ask = () =>
    clientFor(deps.client).messages.parse({
      // The cheap model: this is a summarising job, not a judgement call.
      model: CLASSIFIER_MODEL,
      max_tokens: 256,
      system:
        "You are told a folder's name and a sample of the mail already filed " +
        "in it. Say what belongs in that folder, in one line, as its owner " +
        "would describe it. Describe what the mail actually is, not what the " +
        "name suggests. If the sample is mixed, say so plainly rather than " +
        "inventing a theme.",
      messages: [
        {
          role: "user",
          content: `Folder: ${folder.path}\n\nMail already in it (${sample.length} most recent):\n${lines}`,
        },
      ],
      output_config: { format: zodOutputFormat(folderProfileSchema) },
    });

  const response = deps.spend
    ? await withSpendCeiling(
        {
          orgId: deps.spend.orgId,
          mailboxId: deps.spend.mailboxId,
          kind: "profiling",
          model: CLASSIFIER_MODEL,
        },
        ask,
      )
    : await ask();

  const description = response.parsed_output?.description?.trim();
  if (!description) return null;

  return {
    folderId: folder.id,
    description: description.slice(0, 200),
    topDomains,
    sampleCount: sample.length,
  };
}

async function saveProfile(mailbox: Mailbox, profile: FolderProfile): Promise<void> {
  const db = createAdminSupabase();
  const { error } = await db.from("folder_profiles").upsert(
    {
      org_id: mailbox.org_id,
      mailbox_id: mailbox.id,
      folder_id: profile.folderId,
      description: profile.description,
      top_domains: profile.topDomains,
      sample_count: profile.sampleCount,
      learned_at: new Date().toISOString(),
    },
    { onConflict: "folder_id" },
  );
  if (error) throw new Error(`Could not save folder profile: ${error.message}`);
}

/** What the classifier is told about each folder, keyed by path. */
export async function profilesForMailbox(
  mailboxId: string,
): Promise<Map<string, { description: string; topDomains: string[] }>> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("folder_profiles")
    .select("description,top_domains,folders!inner(path)")
    .eq("mailbox_id", mailboxId)
    .returns<Array<{ description: string; top_domains: string[]; folders: { path: string } }>>();

  return new Map(
    (data ?? []).map((row) => [
      row.folders.path,
      { description: row.description, topDomains: row.top_domains ?? [] },
    ]),
  );
}
