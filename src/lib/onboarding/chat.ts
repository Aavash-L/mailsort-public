import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { MODEL_GUARDRAIL } from "@/lib/moderation/hate";
import { withSpendCeiling } from "@/lib/billing/ai-ceiling";
import { anthropicApiKey } from "@/lib/env";
import { organizationPlanSchema, validatePlan } from "./plan";
import { describeScan } from "./scan";
import { TEMPLATE_LIST, guessTemplate } from "./templates";
import type { OrganizationPlan } from "./plan";
import type { ScanResult } from "./scan";

/**
 * The onboarding conversation. Unlike classification — which is high volume
 * and runs on Haiku — this is one conversation per mailbox where the
 * reasoning is the whole point, so it runs on Sonnet.
 */
export const ONBOARDING_MODEL = "claude-sonnet-5";

export const MAX_TURNS = 40;

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  at: string;
}

/** Both halves of a turn: what to say, and the plan as it now stands. */
const chatResponseSchema = z.object({
  reply: z
    .string()
    .describe(
      "What to say to the user. Plain, warm, and brief — two or three " +
        "sentences. Describe what changed, not the whole plan; they can see it.",
    ),
  plan: organizationPlanSchema,
});

export type ChatResponse = z.infer<typeof chatResponseSchema>;

const SYSTEM_PROMPT = `You help someone set up how their email gets organized. You are looking at a summary of the last 14 days of their mailbox: sender domains, message counts, and a few subject lines. You never see message bodies.

Your job is to propose a folder structure that fits *this* mailbox, then adjust it as they ask.

Folders they already have:
- Keep them. Someone who made a folder had a reason, and quietly replacing it with your own version is the fastest way to lose their trust. Include it in the plan with existing set to true.
- If one of their folders overlaps with something you would have proposed, use theirs and keep their name. Do not create "Receipts" next to their "Purchases".
- If a folder of theirs is empty or you cannot tell what it is for, keep it and say in your reply that you have left it alone and it will not be filed into unless they tell you what belongs there.
- You cannot delete anything, and you should not offer to. If they want a folder gone they can delete it in their mail client. Say so plainly if they ask.
- Mention what you did with their existing folders in your first reply. Naming them is how they know you actually looked.

What makes a good plan:
- Between four and eight top-level folders. A folder nobody ever opens is worse than no folder.
- Every folder must be justified by mail actually in the scan. Do not add "Travel" to a mailbox with no travel mail.
- Name folders the way this person would. Match the vocabulary in their mail.
- Nest only when there is a real set: "Clients/Acme" earns its place when several clients appear, "Receipts/Amazon" rarely does.
- Rules are for the unambiguous cases — a specific sender or domain that always belongs somewhere. Do not write a rule for something the classifier can judge.

Editing:
- When they ask for a change, make exactly that change and leave everything else alone.
- If a request is ambiguous, make the most reasonable interpretation and say what you assumed. Do not interrogate them.
- If a request would make the plan worse, say so in one sentence, then do it anyway. It is their mailbox.

Mark existing:true on any folder that is already in their mailbox, and existing:false on ones you are proposing to create.

Always return the complete plan, not a diff. Every rule's folder_path must be a folder in the plan. Nested folders need their parent listed too. Never list the review folder as a category.`;

export interface ChatDeps {
  client?: Anthropic;
  /** Whose bill this turn lands on, and the ceiling it must respect. */
  spend?: { orgId: string; mailboxId?: string | null };
}

export interface DraftParams {
  scan: ScanResult;
  mailboxAddress: string;
  /** Plan ceiling. Proposing past it only sets up a refusal at confirm. */
  maxFolders?: number | null;
}

export interface EditParams extends DraftParams {
  plan: OrganizationPlan;
  history: ChatTurn[];
  message: string;
}

let cachedClient: Anthropic | null = null;

/** One conversational turn, inside the daily spend ceiling. */
function ask<T extends { usage?: unknown }>(
  deps: ChatDeps,
  call: () => Promise<T>,
): Promise<T> {
  if (!deps.spend) return call();
  return withSpendCeiling(
    {
      orgId: deps.spend.orgId,
      mailboxId: deps.spend.mailboxId,
      kind: "conversation",
      model: ONBOARDING_MODEL,
    },
    call,
  );
}

function clientFor(deps: ChatDeps = {}): Anthropic {
  if (deps.client) return deps.client;
  if (!cachedClient) cachedClient = new Anthropic({ apiKey: anthropicApiKey() });
  return cachedClient;
}

/** First pass: look at the scan, pick a starting shape, propose it. */
export async function draftPlan(
  params: DraftParams,
  deps: ChatDeps = {},
): Promise<ChatResponse> {
  const response = await ask(deps, () =>
    clientFor(deps).messages.parse({
      model: ONBOARDING_MODEL,
      max_tokens: 8000,
      thinking: { type: "adaptive" },
      system: [
        { type: "text", text: `${SYSTEM_PROMPT}\n\n${MODEL_GUARDRAIL}` },
        { type: "text", text: templateReference(), cache_control: { type: "ephemeral" } },
      ],
      messages: [
        {
          role: "user",
          content:
            `This is ${params.mailboxAddress}.\n\n` +
            `${describeScan(params.scan)}\n\n` +
            `A rough guess at the closest starting point is "${guessTemplate(
              params.scan.clusters.map((c) => c.domain),
            )}", but trust the mail over the guess.\n\n` +
            (params.maxFolders
              ? `This person's plan allows at most ${params.maxFolders} folders, ` +
                `not counting the review folder. Propose no more than that, and ` +
                `choose the ${params.maxFolders} that cover the most of their mail.\n\n`
              : "") +
            `Propose a folder structure for this mailbox.`,
        },
      ],
      output_config: { format: zodOutputFormat(chatResponseSchema) },
    }),
  );

  return unwrap(response.parsed_output);
}

/** Every later turn: apply a plain-English edit to the plan in hand. */
export async function editPlan(
  params: EditParams,
  deps: ChatDeps = {},
): Promise<ChatResponse> {
  const problems = validatePlan(params.plan)
    .filter((p) => p.severity === "error")
    .map((p) => `- ${p.message}`);

  const response = await ask(deps, () =>
    clientFor(deps).messages.parse({
      model: ONBOARDING_MODEL,
      max_tokens: 8000,
      thinking: { type: "adaptive" },
      system: [
        { type: "text", text: `${SYSTEM_PROMPT}\n\n${MODEL_GUARDRAIL}` },
        { type: "text", text: templateReference(), cache_control: { type: "ephemeral" } },
      ],
      messages: [
        {
          role: "user",
          content:
            `This is ${params.mailboxAddress}.\n\n${describeScan(params.scan)}`,
        },
        {
          role: "assistant",
          content: "Here is the plan as it stands.",
        },
        {
          role: "user",
          content:
            `Current plan:\n${JSON.stringify(params.plan, null, 2)}` +
            (problems.length
              ? `\n\nThe current plan has problems to fix while you are here:\n${problems.join("\n")}`
              : ""),
        },
        // Only the recent exchange matters; the plan itself carries the state.
        ...params.history.slice(-8).map((turn) => ({
          role: turn.role,
          content: turn.content,
        })),
        {
          role: "user" as const,
          content: params.maxFolders
            ? `${params.message}\n\n(Their plan allows at most ${params.maxFolders} folders, not counting the review folder.)`
            : params.message,
        },
      ],
      output_config: { format: zodOutputFormat(chatResponseSchema) },
    }),
  );

  return unwrap(response.parsed_output);
}

export class OnboardingChatError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "OnboardingChatError";
  }
}

function unwrap(parsed: ChatResponse | null): ChatResponse {
  if (!parsed) {
    throw new OnboardingChatError("The model did not return a usable plan");
  }
  return parsed;
}

function templateReference(): string {
  return [
    "Common starting points, for reference. Adapt them; do not copy one wholesale:",
    ...TEMPLATE_LIST.map(
      (t) =>
        `- ${t.label}: ${t.plan.folders.map((f) => f.path).join(", ")}`,
    ),
  ].join("\n");
}
