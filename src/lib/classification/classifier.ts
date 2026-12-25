import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { anthropicApiKey } from "@/lib/env";
import { withSpendCeiling } from "@/lib/billing/ai-ceiling";
import type { ClassificationSubject } from "./types";

/**
 * The model tier is deliberate: classification is a high-volume, low-judgement
 * task, so it runs on Haiku. Onboarding chat and plain-English rule parsing —
 * where the reasoning actually matters — use Sonnet in the next phase.
 */
export const CLASSIFIER_MODEL = "claude-haiku-4-5";

/** Cap on the provider-supplied preview we are willing to send. */
export const BODY_PREVIEW_LIMIT = 500;

export const classificationSchema = z.object({
  folder: z
    .string()
    .describe(
      "Exact folder path from the provided list, or a new path under an " +
        "existing top-level folder. Empty string to leave the message alone.",
    ),
  create_new_folder: z
    .boolean()
    .describe("True only when `folder` is not already in the list."),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe("0 to 1. Be honest: below 0.85 sends this to human review."),
  // Deliberately unconstrained. A `.max()` here makes an otherwise perfect
  // classification unparseable the moment the model writes one long sentence,
  // and the whole decision is lost. Ask for brevity in the description, then
  // trim on our side.
  reason: z
    .string()
    .describe("One short sentence, under 200 characters, that a user would find convincing."),
});

/** Keeps the activity feed readable without ever failing a classification. */
export const REASON_LIMIT = 200;

export type ClassificationJson = z.infer<typeof classificationSchema>;

const SYSTEM_PROMPT = `You file incoming email into a user's folders. You do one thing: pick the best folder for a message.

How to decide:
- Prefer an existing folder. Only propose a new one when nothing in the list is a reasonable home and the sender clearly represents a recurring category.
- A new folder must sit under one of the existing top-level folders.
- Judge by who sent it and what it is, not by whether it looks important.
- Promotional mail from a company the user does business with is not the same as a personal message from that company.

Confidence, honestly:
- 0.9+ : the sender or subject makes the category unambiguous.
- 0.85-0.9 : a clear fit with one plausible alternative.
- below 0.85 : genuinely uncertain. Say so. A wrong file is worse than a review.
Do not inflate confidence to avoid review.

Return the folder path exactly as written in the list, including capitalisation and any "/" nesting. If no folder fits and a new one is not warranted, return an empty string.`;

export interface ClassifierDeps {
  client?: Anthropic;
  apiKey?: string;
  /**
   * Whose bill this call lands on, and the ceiling it must respect. Absent
   * in unit tests, where no spend is recorded.
   */
  spend?: { orgId: string; mailboxId?: string | null };
}

/** What a folder actually holds, learned from the mail already filed there. */
export interface FolderProfileSummary {
  description: string;
  topDomains: string[];
}

export interface ClassifyParams {
  subject: ClassificationSubject;
  folderPaths: string[];
  /** Names the model may nest new folders under. */
  approvedRoots: string[];
  mailboxDescription?: string;
  /**
   * Keyed by folder path. A folder called "Ops" or a client's initials tells
   * the model nothing; the line under it does, and the domains say who
   * actually writes there. Folders without a profile are listed plainly.
   */
  folderProfiles?: Map<string, FolderProfileSummary>;
}

let cachedClient: Anthropic | null = null;

function clientFor(deps: ClassifierDeps = {}): Anthropic {
  if (deps.client) return deps.client;
  if (!cachedClient) {
    cachedClient = new Anthropic({ apiKey: deps.apiKey ?? anthropicApiKey() });
  }
  return cachedClient;
}

export async function classifyWithModel(
  params: ClassifyParams,
  deps: ClassifierDeps = {},
): Promise<ClassificationJson> {
  const client = clientFor(deps);

  const send = () =>
    client.messages.parse({
      model: CLASSIFIER_MODEL,
      max_tokens: 512,
      system: [
        {
          type: "text",
          text: SYSTEM_PROMPT,
        },
        {
          // The folder list is stable across a whole backfill, so it sits
          // behind a cache breakpoint. Only the per-message block varies.
          type: "text",
          text: folderContext(params),
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [{ role: "user", content: describeMessage(params.subject) }],
      output_config: { format: zodOutputFormat(classificationSchema) },
    });

  let response;
  try {
    response = deps.spend
      ? await withSpendCeiling(
          {
            orgId: deps.spend.orgId,
            mailboxId: deps.spend.mailboxId,
            kind: "classification",
            model: CLASSIFIER_MODEL,
          },
          send,
        )
      : await send();
  } catch (error) {
    // A schema violation is not transient — the same request produces the same
    // bad shape — so surface it as a ClassifierError the pipeline can turn
    // into a review. Anything else (rate limits, 5xx) propagates so the queue
    // can retry it properly.
    if (isSchemaFailure(error)) {
      throw new ClassifierError(
        "The model returned a classification that did not fit the schema",
        error,
      );
    }
    throw error;
  }

  const parsed = response.parsed_output;
  if (!parsed) {
    throw new ClassifierError("The model returned no usable classification");
  }

  return {
    ...parsed,
    reason: parsed.reason.slice(0, REASON_LIMIT),
  };
}

function isSchemaFailure(error: unknown): boolean {
  return (
    error instanceof Error && /parse structured output|validation/i.test(error.message)
  );
}

export class ClassifierError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "ClassifierError";
  }
}

export function folderContext(params: ClassifyParams): string {
  const lines = [
    "Available folders:",
    ...params.folderPaths.map((path) => {
      const profile = params.folderProfiles?.get(path);
      if (!profile?.description) return `- ${path}`;
      const domains = profile.topDomains.slice(0, 5).join(", ");
      return `- ${path} — ${profile.description}` + (domains ? ` (mail from: ${domains})` : "");
    }),
  ];
  if (params.approvedRoots.length > 0) {
    lines.push(
      "",
      `New folders are only allowed under: ${params.approvedRoots.join(", ")}`,
    );
  }
  if (params.mailboxDescription) {
    lines.push("", `About this mailbox: ${params.mailboxDescription}`);
  }
  return lines.join("\n");
}

/**
 * The complete set of facts the model sees. The preview comes straight from
 * the provider's own snippet field and is never stored on our side.
 */
export function describeMessage(subject: ClassificationSubject): string {
  const lines = [
    `From: ${subject.senderName ? `${subject.senderName} <${subject.senderEmail}>` : subject.senderEmail}`,
    `Sender domain: ${subject.senderDomain}`,
    `Subject: ${subject.subject ?? "(none)"}`,
  ];

  if (subject.listId) lines.push(`Mailing list: ${subject.listId}`);
  if (subject.hasAttachments) lines.push("Has attachments: yes");

  const preview = subject.bodyPreview?.trim();
  if (preview) {
    lines.push("", `Preview: ${preview.slice(0, BODY_PREVIEW_LIMIT)}`);
  }

  return lines.join("\n");
}
