import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { anthropicApiKey } from "@/lib/env";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { canCreateFolder } from "@/lib/billing/limits";
import { comparablePath, normalizePath } from "@/lib/providers/path";
import { adapterForMailbox } from "@/lib/providers";
import {
  removeFolder,
  renameFolder,
  type FolderOperationResult,
} from "@/lib/folders/operations";
import { toConditions } from "@/lib/onboarding/apply";
import { planRuleSchema } from "@/lib/onboarding/plan";
import { ONBOARDING_MODEL } from "@/lib/onboarding/chat";
import { withSpendCeiling } from "@/lib/billing/ai-ceiling";
import type { Folder, Mailbox, Rule } from "@/lib/db/types";
import { MODEL_GUARDRAIL } from "@/lib/moderation/hate";

/**
 * "Put anything from Stripe in Payments" — turned into rules, previewed, and
 * only then applied. Same model as onboarding, because parsing an instruction
 * into a precise rule is the same kind of judgement.
 */

const folderOperationSchema = z.object({
  op: z.enum(["create", "rename", "remove"]),
  path: z
    .string()
    .describe("The folder to act on, exactly as it appears in the list."),
  new_path: z
    .string()
    .describe(
      "For rename: the new full path. Moving a folder is a rename with " +
        "different parents. Empty string otherwise.",
    ),
  move_messages_to: z
    .string()
    .describe(
      "For remove: where its mail should go. Empty string sends it back to " +
        "the inbox. Mail is never deleted.",
    ),
  reason: z
    .string()
    .describe("One short line the user will read before approving this."),
});

/**
 * A rule either files mail somewhere or deliberately leaves it alone. The
 * second is a real answer to "I don't want this sorted" — the message stays
 * in the inbox, unlabelled, exactly as it arrived.
 */
export const editorRuleSchema = planRuleSchema.extend({
  action: z
    .enum(["move", "leave_in_inbox"])
    .describe(
      "move files it into folder_path. leave_in_inbox does nothing at all to " +
        "it: no folder, no label, no archiving.",
    ),
  folder_path: z
    .string()
    .describe("Where it goes. Empty string when the action is leave_in_inbox."),
});

export type EditorRule = z.infer<typeof editorRuleSchema>;

const proposalSchema = z.object({
  reply: z
    .string()
    .describe("One or two sentences telling the user what you changed and why."),
  create: z.array(editorRuleSchema).describe("Rules to add."),
  delete_rule_names: z
    .array(z.string())
    .describe("Names of existing rules to remove, exactly as given."),
  folder_operations: z
    .array(folderOperationSchema)
    .describe("Folders to create, rename or remove."),
  mail_lookup: z
    .object({
      needed: z
        .boolean()
        .describe(
          "True when answering needs their actual mail — what arrived, who " +
            "wrote, how many of something. False for everything else.",
        ),
      from_date: z
        .string()
        .describe("First day to look at, YYYY-MM-DD in their time zone. Empty when not needed."),
      to_date: z
        .string()
        .describe("Last day to look at, YYYY-MM-DD in their time zone. Empty when not needed."),
    })
    .describe("Whether to read their mail to answer a question about it."),
});

export type FolderOperation = z.infer<typeof folderOperationSchema>;

export type RuleProposal = z.infer<typeof proposalSchema>;

const SYSTEM_PROMPT = `You turn a plain-English instruction about someone's email into precise changes: rules about where mail goes, and changes to the folders themselves.

You are given the folders that exist and the rules already in force.

Rules:
- A rule is for the unambiguous cases: a sender or domain that always belongs somewhere. If judgement is needed, no rule — the classifier already handles that well.
- Prefer one rule with several values over several near-identical rules. "Nike and Adidas" is one rule matching a domain list, not two rules.
- Only target a folder that exists, or create it in folder_operations first.
- When the instruction replaces something, delete the rule it replaces rather than leaving both in force.
- "Don't sort this", "leave these in my inbox", "stop moving mail from X" all mean a rule with action leave_in_inbox. That message is then left exactly as it arrived — not filed, not labelled, not archived — and folder_path stays empty. Do not invent a folder called Inbox for this; the inbox is where mail already is.
- Someone asking not to have their inbox emptied at all, for every sender, is asking for a setting rather than a rule. Say that it is the "keep mail in my inbox" switch on this page and propose nothing.

Folders:
- "Rename X to Y", "move X under Y", "call this something else" are renames. Moving a folder is a rename with different parents: "Receipts" under "Money" becomes "Money/Receipts".
- "Delete X", "get rid of X", "I don't need X" are removals. Removing a folder never deletes mail — every message in it is moved somewhere first. If the instruction says where, put that in move_messages_to; otherwise leave it empty and the mail returns to the inbox.
- A rename carries everything with it: the folders inside it, and every rule already aiming at it. Never re-create a rule because its folder was renamed, and never list its old name for deletion. A rename on its own is a complete answer.
- Removing a folder removes the rules that pointed at it, for the same reason. Do not list those separately either.
- Say what happens to the mail in your reply whenever you propose removing a folder. People assume deleting a folder deletes what is in it, and they need to hear that it does not.
- You cannot remove the review folder or the mail provider's own folders like Inbox, Sent or Spam. If asked, say so.
- A folder with folders inside it has to be emptied of those first. Say that rather than proposing something that will fail.

If the instruction does not call for any change, return nothing and say why in one sentence. That includes questions about Mailsort, their folders or their rules: answer them in the reply and propose nothing.

Questions about what is in their mail — "how many internships did I apply to today", "did anyone from Stripe write this week", "what came in this morning" — are answered by reading it, which happens in a second step. For those, set mail_lookup.needed and the dates the question covers, propose nothing, and keep the reply to a few words such as "Looking through today's mail." "Today" is the date given below; "this week" starts on the Monday; with no period mentioned, use today. Leave mail_lookup.needed false for anything else.

Earlier turns may be included. Use them to understand follow-ups like "actually, call it Money instead", but only propose what the latest message asks for, against the folders and rules as they stand now. An earlier proposal may or may not have been applied — the current state above is the truth.

Never invent an instruction the user did not give. When something is ambiguous, take the most reasonable reading and say what you assumed.`;

export interface EditDeps {
  client?: Anthropic;
}

let cachedClient: Anthropic | null = null;

function clientFor(deps: EditDeps = {}): Anthropic {
  if (deps.client) return deps.client;
  if (!cachedClient) cachedClient = new Anthropic({ apiKey: anthropicApiKey() });
  return cachedClient;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** How much earlier conversation a follow-up may lean on. */
export const MAX_HISTORY_TURNS = 10;

/**
 * Earlier turns, made safe to send: trimmed, capped, and strictly
 * alternating user/assistant ending on an assistant turn, so the new
 * instruction is always the one the model answers. Anything malformed is
 * dropped rather than trusted — this comes from the browser.
 */
export function conversationFor(
  history: ChatTurn[],
  instruction: string,
): Array<{ role: "user" | "assistant"; content: string }> {
  const clean = history
    .map((turn) => ({ role: turn.role, content: turn.content.trim().slice(0, 2000) }))
    .filter((turn) => turn.content.length > 0)
    .slice(-MAX_HISTORY_TURNS);

  const alternating: ChatTurn[] = [];
  for (const turn of clean) {
    const previous = alternating[alternating.length - 1];
    if (!previous ? turn.role !== "user" : previous.role === turn.role) continue;
    alternating.push(turn);
  }
  if (alternating[alternating.length - 1]?.role === "user") alternating.pop();

  return [...alternating, { role: "user", content: instruction }];
}

export interface ProposeParams {
  mailbox: Mailbox;
  instruction: string;
  /** Earlier turns of this conversation, oldest first. */
  history?: ChatTurn[];
  /** Null when the plan does not cap folders. */
  maxFolders?: number | null;
  /** Their calendar date and zone, so "today" in a question means their today. */
  today?: { date: string; timeZone: string };
  /** How far back a question about their mail may look. */
  windowDays?: number;
}

/** The dates to read, when the message was a question about their mail. */
export function mailLookupOf(
  proposal: RuleProposal,
): { fromDate: string; toDate: string } | null {
  const lookup = proposal.mail_lookup;
  if (!lookup?.needed) return null;
  return { fromDate: lookup.from_date, toDate: lookup.to_date };
}

/** True when a proposal will change folders, not only rules. */
export function touchesFolders(proposal: Pick<RuleProposal, "folder_operations">): boolean {
  return proposal.folder_operations.length > 0;
}

/** True when anything in the proposal is hard to walk back. */
export function isDestructive(proposal: Pick<RuleProposal, "folder_operations">): boolean {
  return proposal.folder_operations.some((op) => op.op === "remove");
}

export async function proposeRuleChange(
  params: ProposeParams,
  deps: EditDeps = {},
): Promise<RuleProposal> {
  const db = createAdminSupabase();

  const [{ data: folders }, { data: rules }] = await Promise.all([
    db.from("folders").select("*").eq("mailbox_id", params.mailbox.id).returns<Folder[]>(),
    db.from("rules").select("*").eq("mailbox_id", params.mailbox.id).returns<Rule[]>(),
  ]);

  const response = await withSpendCeiling(
    {
      orgId: params.mailbox.org_id,
      mailboxId: params.mailbox.id,
      kind: "conversation",
      model: ONBOARDING_MODEL,
    },
    () =>
      clientFor(deps).messages.parse({
        model: ONBOARDING_MODEL,
        max_tokens: 4000,
        thinking: { type: "adaptive" },
        system: [
          { type: "text", text: `${SYSTEM_PROMPT}\n\n${MODEL_GUARDRAIL}` },
          {
            type: "text",
            text: describeState(folders ?? [], rules ?? [], params.maxFolders),
            cache_control: { type: "ephemeral" },
          },
          // After the cache point: the date changes daily, the folders do not.
          { type: "text", text: describeToday(params.today, params.windowDays) },
        ],
        // The folders and rules above are re-read on every turn, so a follow-up
        // sees the effect of anything applied since.
        messages: conversationFor(params.history ?? [], params.instruction),
        output_config: { format: zodOutputFormat(proposalSchema) },
      }),
  );

  const parsed = response.parsed_output;
  if (!parsed) throw new Error("Could not understand that instruction");
  return parsed;
}

/**
 * Applies a proposal the user has seen. Split from proposeRuleChange so the
 * preview is not merely advisory: nothing changes until this is called.
 */
export interface ApplyOutcome {
  created: number;
  deleted: number;
  folderChanges: string[];
  /** Anything we declined, so the user hears about it rather than guessing. */
  problems: string[];
}

export async function applyRuleChange(params: {
  mailbox: Mailbox;
  /** A question's lookup is never applied, so it is not needed here. */
  proposal: Omit<RuleProposal, "mail_lookup">;
  actorUserId: string;
  request?: Request;
}): Promise<ApplyOutcome> {
  const db = createAdminSupabase();
  const { mailbox, proposal } = params;
  const folderChanges: string[] = [];
  const problems: string[] = [];

  // Folders first: a rule pointing at a folder created in the same breath
  // would otherwise be rejected for aiming at something that does not exist.
  for (const operation of proposal.folder_operations ?? []) {
    const outcome = await applyFolderOperation({
      mailbox,
      operation,
      actorUserId: params.actorUserId,
    });
    (outcome.ok ? folderChanges : problems).push(outcome.message);
  }

  const { data: folders } = await db
    .from("folders")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .returns<Folder[]>();

  const knownPaths = new Set(
    (folders ?? []).map((f) => comparablePath(f.path)),
  );

  let deleted = 0;
  for (const name of proposal.delete_rule_names) {
    const { count } = await db
      .from("rules")
      .delete({ count: "exact" })
      .eq("mailbox_id", mailbox.id)
      .eq("name", name);
    deleted += count ?? 0;
  }

  let created = 0;
  for (const rule of proposal.create) {
    if (rule.action === "leave_in_inbox") {
      const { error } = await db.from("rules").insert({
        org_id: mailbox.org_id,
        mailbox_id: mailbox.id,
        scope: "mailbox",
        name: rule.name,
        description: "Left in the inbox on purpose",
        // Above the filing rules: "don't touch this" has to beat "file this".
        priority: 20,
        enabled: true,
        conditions: toConditions(rule),
        action: { type: "skip" },
        origin: "user",
        created_by: params.actorUserId,
      });
      if (!error) created++;
      continue;
    }

    const path = normalizePath(rule.folder_path);
    // A rule pointing at a folder that does not exist would silently never
    // fire. Refuse it rather than create a rule that cannot work.
    if (!knownPaths.has(comparablePath(path))) {
      problems.push(
        `Skipped the rule "${rule.name}" — there is no folder called ${path}.`,
      );
      continue;
    }

    const { error } = await db.from("rules").insert({
      org_id: mailbox.org_id,
      mailbox_id: mailbox.id,
      scope: "mailbox",
      name: rule.name,
      description: "Added from a plain-English instruction",
      priority: 30,
      enabled: true,
      conditions: toConditions(rule),
      action: { type: "move", folder_path: path },
      origin: "user",
      created_by: params.actorUserId,
    });
    if (!error) created++;
  }

  await recordAudit({
    orgId: mailbox.org_id,
    actorUserId: params.actorUserId,
    action: "rules.edited",
    targetType: "mailbox",
    targetId: mailbox.id,
    metadata: { created, deleted, folder_changes: folderChanges.length },
    request: params.request,
  });

  return { created, deleted, folderChanges, problems };
}

/** Turns one proposed folder change into the real thing. */
async function applyFolderOperation(params: {
  mailbox: Mailbox;
  operation: FolderOperation;
  actorUserId: string;
}): Promise<FolderOperationResult> {
  const { mailbox, operation } = params;
  const db = createAdminSupabase();

  if (operation.op === "create") {
    const path = normalizePath(operation.path);
    if (!path) return { ok: false, message: "That isn't a usable folder name" };

    const verdict = await canCreateFolder({
      orgId: mailbox.org_id,
      mailboxId: mailbox.id,
    });
    if (!verdict.allowed) {
      return { ok: false, message: verdict.reason ?? "Your plan does not cover that" };
    }

    try {
      const adapter = adapterForMailbox(mailbox);
      const created = await adapter.createFolder(path);
      await db.from("folders").upsert(
        {
          org_id: mailbox.org_id,
          mailbox_id: mailbox.id,
          provider_folder_id: created.id,
          name: created.name,
          path: created.path,
          kind: "managed",
          origin: "user",
          /**
           * A folder deleted in the mail client leaves its row behind,
           * inactive, because decisions still point at it. Re-creating the
           * same name upserts onto that row — and without this it stayed
           * inactive, so the folder existed in Gmail, appeared to have been
           * made, and was never offered to the sorter. Nothing ever filed
           * into it and there was no way to tell why.
           */
          is_active: true,
        },
        { onConflict: "mailbox_id,path" },
      );
      return { ok: true, message: `Created ${created.path}` };
    } catch (error) {
      return { ok: false, message: describe(error, `create ${path}`) };
    }
  }

  const { data: folder } = await db
    .from("folders")
    .select("id,path")
    .eq("mailbox_id", mailbox.id)
    .returns<Array<{ id: string; path: string }>>();

  const target = (folder ?? []).find(
    (f) => comparablePath(f.path) === comparablePath(operation.path),
  );
  if (!target) {
    return { ok: false, message: `There is no folder called ${operation.path}` };
  }

  try {
    if (operation.op === "rename") {
      return await renameFolder({
        mailbox,
        folderId: target.id,
        newPath: operation.new_path,
        actorUserId: params.actorUserId,
      });
    }
    return await removeFolder({
      mailbox,
      folderId: target.id,
      moveMessagesTo: operation.move_messages_to?.trim() || null,
      actorUserId: params.actorUserId,
    });
  } catch (error) {
    return { ok: false, message: describe(error, `change ${target.path}`) };
  }
}

function describe(error: unknown, what: string): string {
  const detail = error instanceof Error ? error.message : "something went wrong";
  return `Couldn't ${what}: ${detail}`;
}

function describeToday(
  today: ProposeParams["today"],
  windowDays: number | undefined,
): string {
  const date = today?.date ?? new Date().toISOString().slice(0, 10);
  const zone = today?.timeZone ?? "UTC";
  const reach =
    windowDays != null
      ? ` Their plan lets Mailsort look back ${windowDays} days, no further.`
      : "";
  return `Today is ${date} in their time zone (${zone}).${reach}`;
}

function describeState(
  folders: Folder[],
  rules: Rule[],
  maxFolders?: number | null,
): string {
  const sorting = folders.filter(
    (f) => f.kind === "managed" || f.kind === "user",
  );
  const lines = ["Folders that exist:"];
  for (const folder of folders.filter((f) => f.kind !== "system")) {
    lines.push(`- ${folder.path}`);
  }

  if (maxFolders != null) {
    lines.push(
      "",
      `Their plan allows ${maxFolders} sorting folders and ${sorting.length} ` +
        `${sorting.length === 1 ? "is" : "are"} in use. If they ask for more, ` +
        `say they would need to remove one or upgrade, and propose nothing.`,
    );
  }

  lines.push("", rules.length ? "Rules already in force:" : "No rules yet.");
  for (const rule of rules) {
    const conditions = rule.conditions.conditions
      .map((c) => `${c.field} ${c.op} ${JSON.stringify(c.value)}`)
      .join(rule.conditions.match === "all" ? " AND " : " OR ");
    lines.push(`- "${rule.name}": ${conditions} -> ${rule.action.folder_path}`);
  }

  return lines.join("\n");
}
