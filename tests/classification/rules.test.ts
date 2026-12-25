import { describe, expect, it } from "vitest";
import {
  findMatchingRule,
  matchesRule,
  orderRules,
  ruleFromCorrection,
} from "@/lib/classification/rules";
import type { ClassificationSubject } from "@/lib/classification/types";
import type { Rule, RuleConditions } from "@/lib/db/types";

function subject(
  overrides: Partial<ClassificationSubject> = {},
): ClassificationSubject {
  return {
    messageId: "m1",
    threadId: "t1",
    senderEmail: "news@nike.com",
    senderName: "Nike Team",
    senderDomain: "nike.com",
    recipients: ["me@example.com"],
    subject: "Your order has shipped",
    receivedAt: new Date("2026-09-05T10:00:00Z"),
    listId: "<news.nike.com>",
    hasAttachments: false,
    currentFolderIds: ["INBOX"],
    currentFolderPaths: ["INBOX"],
    ...overrides,
  };
}

let seq = 0;
function rule(overrides: Partial<Rule> = {}): Rule {
  seq++;
  return {
    id: `rule-${seq}`,
    org_id: "org-1",
    mailbox_id: "mb-1",
    scope: "mailbox",
    name: `Rule ${seq}`,
    description: null,
    priority: 100,
    enabled: true,
    conditions: {
      match: "all",
      conditions: [{ field: "sender_domain", op: "equals", value: "nike.com" }],
    },
    action: { type: "move", folder_path: "Brand Deals" },
    origin: "user",
    created_by: "user-1",
    hit_count: 0,
    last_hit_at: null,
    created_at: `2026-01-0${(seq % 9) + 1}T00:00:00Z`,
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function conditions(
  list: RuleConditions["conditions"],
  match: "all" | "any" = "all",
): RuleConditions {
  return { match, conditions: list };
}

describe("matchesRule :: operators", () => {
  it("matches an exact sender domain, case-insensitively", () => {
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "sender_domain", op: "equals", value: "NIKE.com" }]),
      ),
    ).toBe(true);
  });

  it("matches a substring of the subject line", () => {
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "subject", op: "contains", value: "shipped" }]),
      ),
    ).toBe(true);
  });

  it("supports not_equals and not_contains", () => {
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "sender_domain", op: "not_equals", value: "adidas.com" }]),
      ),
    ).toBe(true);
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "subject", op: "not_contains", value: "invoice" }]),
      ),
    ).toBe(true);
  });

  it("supports starts_with and ends_with", () => {
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "sender_email", op: "starts_with", value: "news@" }]),
      ),
    ).toBe(true);
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "sender_domain", op: "ends_with", value: ".com" }]),
      ),
    ).toBe(true);
  });

  it("supports `in` with a list, which is how 'Nike and Adidas' is expressed", () => {
    const cond = conditions([
      { field: "sender_domain", op: "in", value: ["nike.com", "adidas.com"] },
    ]);
    expect(matchesRule(subject(), cond)).toBe(true);
    expect(
      matchesRule(subject({ senderDomain: "puma.com" }), cond),
    ).toBe(false);
  });

  it("accepts a comma-separated string for `in` too", () => {
    expect(
      matchesRule(
        subject(),
        conditions([
          { field: "sender_domain", op: "in", value: "nike.com, adidas.com" },
        ]),
      ),
    ).toBe(true);
  });

  it("matches any recipient, not just the first", () => {
    expect(
      matchesRule(
        subject({ recipients: ["other@x.com", "billing@example.com"] }),
        conditions([{ field: "recipient", op: "equals", value: "billing@example.com" }]),
      ),
    ).toBe(true);
  });

  it("matches on the mailing list header", () => {
    expect(
      matchesRule(
        subject(),
        conditions([{ field: "list_id", op: "contains", value: "news.nike" }]),
      ),
    ).toBe(true);
  });

  it("handles the attachment boolean", () => {
    expect(
      matchesRule(
        subject({ hasAttachments: true }),
        conditions([{ field: "has_attachment", op: "is_true" }]),
      ),
    ).toBe(true);
    expect(
      matchesRule(
        subject({ hasAttachments: true }),
        conditions([{ field: "has_attachment", op: "is_false" }]),
      ),
    ).toBe(false);
  });

  it("treats a missing field as empty rather than throwing", () => {
    expect(
      matchesRule(
        subject({ subject: null, listId: null }),
        conditions([{ field: "subject", op: "contains", value: "anything" }]),
      ),
    ).toBe(false);
  });
});

describe("matchesRule :: all vs any", () => {
  const both = [
    { field: "sender_domain" as const, op: "equals" as const, value: "nike.com" },
    { field: "subject" as const, op: "contains" as const, value: "invoice" },
  ];

  it("requires every condition under `all`", () => {
    expect(matchesRule(subject(), conditions(both, "all"))).toBe(false);
  });

  it("requires only one under `any`", () => {
    expect(matchesRule(subject(), conditions(both, "any"))).toBe(true);
  });

  /** A rule with no conditions would otherwise swallow the entire mailbox. */
  it("never matches an empty condition set", () => {
    expect(matchesRule(subject(), conditions([], "all"))).toBe(false);
    expect(matchesRule(subject(), conditions([], "any"))).toBe(false);
  });
});

describe("orderRules", () => {
  it("puts a lower priority number first", () => {
    const low = rule({ priority: 10, name: "first" });
    const high = rule({ priority: 200, name: "last" });
    expect(orderRules([high, low]).map((r) => r.name)).toEqual(["first", "last"]);
  });

  it("prefers a mailbox-specific rule over an org-wide one at equal priority", () => {
    const org = rule({ mailbox_id: null, scope: "org", name: "org" });
    const mine = rule({ mailbox_id: "mb-1", scope: "mailbox", name: "mailbox" });
    expect(orderRules([org, mine]).map((r) => r.name)).toEqual(["mailbox", "org"]);
  });

  it("prefers a personal rule over a shared one", () => {
    const shared = rule({ scope: "mailbox", name: "shared" });
    const personal = rule({ scope: "personal", name: "personal" });
    expect(orderRules([shared, personal]).map((r) => r.name)).toEqual([
      "personal",
      "shared",
    ]);
  });

  it("is stable by creation date, so adding a rule does not reshuffle the rest", () => {
    const older = rule({ created_at: "2026-01-01T00:00:00Z", name: "older" });
    const newer = rule({ created_at: "2026-06-01T00:00:00Z", name: "newer" });
    expect(orderRules([newer, older]).map((r) => r.name)).toEqual([
      "older",
      "newer",
    ]);
  });
});

describe("findMatchingRule", () => {
  it("returns the first rule that matches in priority order", () => {
    const generic = rule({
      priority: 100,
      name: "generic",
      action: { type: "move", folder_path: "Shopping" },
    });
    const specific = rule({
      priority: 10,
      name: "specific",
      action: { type: "move", folder_path: "Brand Deals" },
    });
    const match = findMatchingRule(subject(), [generic, specific]);
    expect(match?.rule.name).toBe("specific");
    expect(match?.action.folder_path).toBe("Brand Deals");
  });

  it("skips disabled rules", () => {
    const disabled = rule({ enabled: false, priority: 1 });
    const active = rule({ priority: 100, name: "active" });
    expect(findMatchingRule(subject(), [disabled, active])?.rule.name).toBe("active");
  });

  it("returns null when nothing matches", () => {
    expect(
      findMatchingRule(subject({ senderDomain: "unknown.com" }), [rule()]),
    ).toBeNull();
  });

  it("returns null for an empty rule set", () => {
    expect(findMatchingRule(subject(), [])).toBeNull();
  });
});

describe("ruleFromCorrection", () => {
  it("turns one tap into a sender rule", () => {
    const created = ruleFromCorrection({
      orgId: "org-1",
      mailboxId: "mb-1",
      userId: "user-1",
      senderEmail: "Billing@Acme.com",
      folderPath: "Clients/Acme",
    });

    expect(created.conditions.conditions[0]).toEqual({
      field: "sender_email",
      op: "equals",
      value: "Billing@Acme.com",
    });
    expect(created.action).toEqual({ type: "move", folder_path: "Clients/Acme" });
    expect(created.origin).toBe("learned");
  });

  it("outranks template rules but not a hand-written one", () => {
    const learned = ruleFromCorrection({
      orgId: "org-1",
      mailboxId: "mb-1",
      userId: null,
      senderEmail: "a@b.com",
      folderPath: "X",
    });
    expect(learned.priority).toBeLessThan(100);
    expect(learned.priority).toBeGreaterThan(0);
  });

  it("matches the sender it was created from", () => {
    const created = ruleFromCorrection({
      orgId: "org-1",
      mailboxId: "mb-1",
      userId: "u",
      senderEmail: "news@nike.com",
      folderPath: "Brand Deals",
    });
    expect(matchesRule(subject(), created.conditions)).toBe(true);
    expect(
      matchesRule(subject({ senderEmail: "other@nike.com" }), created.conditions),
    ).toBe(false);
  });
});
