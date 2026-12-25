import type { Rule, RuleConditions } from "@/lib/db/types";
import type { ClassificationSubject } from "./types";

/**
 * Deterministic matching, evaluated before anything else in the pipeline.
 * Rules always win: if a user has said "Nike goes to Brand Deals", no amount
 * of model confidence gets to overrule it.
 */

export interface RuleMatch {
  rule: Rule;
  action: Rule["action"];
}

/**
 * Ordering decides which rule wins, so it is part of the contract:
 *   1. lower `priority` first — the explicit knob a user can turn
 *   2. a mailbox-specific rule beats an org-wide one at equal priority
 *   3. a personal rule beats a shared one, since it is the narrower statement
 *   4. oldest first, so adding a rule never silently reshuffles the rest
 */
export function orderRules(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;

    const specificity = (r: Rule) => (r.mailbox_id ? 0 : 1);
    if (specificity(a) !== specificity(b)) return specificity(a) - specificity(b);

    const scopeRank = (r: Rule) =>
      r.scope === "personal" ? 0 : r.scope === "mailbox" ? 1 : 2;
    if (scopeRank(a) !== scopeRank(b)) return scopeRank(a) - scopeRank(b);

    return a.created_at.localeCompare(b.created_at);
  });
}

export function findMatchingRule(
  subject: ClassificationSubject,
  rules: Rule[],
): RuleMatch | null {
  for (const rule of orderRules(rules)) {
    if (!rule.enabled) continue;
    if (matchesRule(subject, rule.conditions)) {
      return { rule, action: rule.action };
    }
  }
  return null;
}

export function matchesRule(
  subject: ClassificationSubject,
  conditions: RuleConditions,
): boolean {
  const list = conditions?.conditions ?? [];
  // An empty condition set would match every message. Treat it as a no-op
  // rather than a catch-all that silently swallows the whole mailbox.
  if (list.length === 0) return false;

  const results = list.map((condition) =>
    evaluateCondition(subject, condition),
  );

  return conditions.match === "any"
    ? results.some(Boolean)
    : results.every(Boolean);
}

type Condition = RuleConditions["conditions"][number];

function evaluateCondition(
  subject: ClassificationSubject,
  condition: Condition,
): boolean {
  const { field, op, value } = condition;

  if (field === "has_attachment") {
    if (op === "is_false") return subject.hasAttachments === false;
    return subject.hasAttachments === true;
  }

  const haystacks = fieldValues(subject, field);

  switch (op) {
    case "equals":
      return haystacks.some((h) => h === normalize(value));
    case "not_equals":
      return !haystacks.some((h) => h === normalize(value));
    case "contains":
      return haystacks.some((h) => h.includes(normalize(value)));
    case "not_contains":
      return !haystacks.some((h) => h.includes(normalize(value)));
    case "starts_with":
      return haystacks.some((h) => h.startsWith(normalize(value)));
    case "ends_with":
      return haystacks.some((h) => h.endsWith(normalize(value)));
    case "in": {
      const values = toList(value);
      return haystacks.some((h) => values.includes(h));
    }
    case "is_true":
    case "is_false":
      // Only meaningful for boolean fields, handled above.
      return false;
    default:
      return false;
  }
}

/**
 * A field can have several values (many recipients), so every operator works
 * over a list. Comparison is always lowercased and trimmed — users type
 * "Nike.com" and mean nike.com.
 */
function fieldValues(
  subject: ClassificationSubject,
  field: Condition["field"],
): string[] {
  switch (field) {
    case "sender_email":
      return [normalize(subject.senderEmail)];
    case "sender_domain":
      return [normalize(subject.senderDomain)];
    case "sender_name":
      return [normalize(subject.senderName ?? "")];
    case "subject":
      return [normalize(subject.subject ?? "")];
    case "recipient":
      return subject.recipients.map(normalize);
    case "list_id":
      return [normalize(subject.listId ?? "")];
    default:
      return [];
  }
}

function normalize(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function toList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(normalize);
  return normalize(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Turns "always file mail from this sender here" into a rule, which is what
 * the one-tap prompt after a correction produces.
 */
export function ruleFromCorrection(params: {
  orgId: string;
  mailboxId: string;
  userId: string | null;
  senderEmail: string;
  folderPath: string;
  scope?: "mailbox" | "personal" | "org";
}): {
  org_id: string;
  mailbox_id: string;
  scope: "mailbox" | "personal" | "org";
  name: string;
  conditions: RuleConditions;
  action: { type: "move"; folder_path: string };
  origin: "learned";
  created_by: string | null;
  priority: number;
} {
  return {
    org_id: params.orgId,
    mailbox_id: params.mailboxId,
    scope: params.scope ?? "mailbox",
    name: `Always file ${params.senderEmail} in ${params.folderPath}`,
    conditions: {
      match: "all",
      conditions: [
        { field: "sender_email", op: "equals", value: params.senderEmail },
      ],
    },
    action: { type: "move", folder_path: params.folderPath },
    origin: "learned",
    created_by: params.userId,
    // Learned rules sit ahead of the default 100 so they beat template rules,
    // but behind anything the user wrote by hand at a lower number.
    priority: 50,
  };
}
