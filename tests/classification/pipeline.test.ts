import { describe, expect, it, vi } from "vitest";
import { classifyMessage, topLevelPaths } from "@/lib/classification/pipeline";
import type { PipelineDeps } from "@/lib/classification/pipeline";
import { ClassifierError } from "@/lib/classification/classifier";
import type {
  ClassificationContext,
  ClassificationSubject,
} from "@/lib/classification/types";
import type { Rule } from "@/lib/db/types";

const FOLDERS = [
  "Receipts",
  "Travel",
  "Newsletters",
  "Brand Deals",
  "Clients/Acme Corp",
  "Review",
];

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
    subject: "Collab opportunity",
    receivedAt: new Date("2026-09-05T10:00:00Z"),
    listId: null,
    hasAttachments: false,
    currentFolderIds: ["INBOX"],
    currentFolderPaths: ["INBOX"],
    ...overrides,
  };
}

function context(
  overrides: Partial<ClassificationContext> = {},
): ClassificationContext {
  return {
    mailboxId: "mb-1",
    orgId: "org-1",
    folderPaths: FOLDERS,
    rules: [],
    confidenceThreshold: 0.85,
    autoCreateFolders: true,
    reviewFolderPath: "Review",
    ...overrides,
  };
}

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: "rule-1",
    org_id: "org-1",
    mailbox_id: "mb-1",
    scope: "mailbox",
    name: "Nike to Brand Deals",
    description: null,
    priority: 100,
    enabled: true,
    conditions: {
      match: "all",
      conditions: [{ field: "sender_domain", op: "equals", value: "nike.com" }],
    },
    action: { type: "move", folder_path: "Brand Deals" },
    origin: "user",
    created_by: "u1",
    hit_count: 0,
    last_hit_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function deps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    lookupSender: vi.fn(async () => null),
    classify: vi.fn(async () => ({
      folder: "Newsletters",
      create_new_folder: false,
      confidence: 0.95,
      reason: "Marketing mail from a retailer",
    })),
    countObservations: vi.fn(async () => 5),
    ...overrides,
  };
}

describe("stage 1 :: rules always win", () => {
  it("files by rule without consulting the cache or the model", async () => {
    const d = deps();
    const outcome = await classifyMessage(
      subject(),
      context({ rules: [rule()] }),
      d,
    );

    expect(outcome.folderPath).toBe("Brand Deals");
    expect(outcome.source).toBe("rule");
    expect(outcome.confidence).toBe(1);
    expect(outcome.ruleId).toBe("rule-1");
    expect(d.classify).not.toHaveBeenCalled();
    expect(d.lookupSender).not.toHaveBeenCalled();
  });

  it("beats a cached decision that says otherwise", async () => {
    const d = deps({
      lookupSender: vi.fn(async () => ({
        folderPath: "Newsletters",
        confidence: 0.99,
        decidedBy: "ai" as const,
        hitCount: 40,
      })),
    });
    const outcome = await classifyMessage(subject(), context({ rules: [rule()] }), d);
    expect(outcome.folderPath).toBe("Brand Deals");
    expect(outcome.source).toBe("rule");
  });

  it("honours a skip rule by leaving the message where it is", async () => {
    const outcome = await classifyMessage(
      subject(),
      context({ rules: [rule({ action: { type: "skip" } })] }),
      deps(),
    );
    expect(outcome.folderPath).toBeNull();
    expect(outcome.needsReview).toBe(false);
  });

  it("honours a review rule and keeps the intended destination as a suggestion", async () => {
    const outcome = await classifyMessage(
      subject(),
      context({
        rules: [rule({ action: { type: "review", folder_path: "Brand Deals" } })],
      }),
      deps(),
    );
    expect(outcome.folderPath).toBe("Review");
    expect(outcome.needsReview).toBe(true);
    expect(outcome.suggestedPath).toBe("Brand Deals");
  });

  it("falls through to later stages when no rule matches", async () => {
    const d = deps();
    const outcome = await classifyMessage(
      subject({ senderDomain: "unknown.com" }),
      context({ rules: [rule()] }),
      d,
    );
    expect(outcome.source).toBe("ai");
    expect(d.classify).toHaveBeenCalled();
  });
});

describe("stage 2 :: sender cache", () => {
  it("reuses a confident past decision and skips the model", async () => {
    const d = deps({
      lookupSender: vi.fn(async () => ({
        folderPath: "Brand Deals",
        confidence: 0.93,
        decidedBy: "ai" as const,
        hitCount: 12,
      })),
    });

    const outcome = await classifyMessage(subject(), context(), d);

    expect(outcome.folderPath).toBe("Brand Deals");
    expect(outcome.source).toBe("cache");
    expect(outcome.confidence).toBe(0.93);
    expect(d.classify).not.toHaveBeenCalled();
  });

  it("credits a user correction in the reason", async () => {
    const d = deps({
      lookupSender: vi.fn(async () => ({
        folderPath: "Brand Deals",
        confidence: 1,
        decidedBy: "manual" as const,
        hitCount: 1,
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.reason).toMatch(/you filed/i);
  });

  /** A renamed or deleted folder must not send mail into the void. */
  it("falls through to the model when the cached folder is gone", async () => {
    const d = deps({
      lookupSender: vi.fn(async () => ({
        folderPath: "Folder That Was Deleted",
        confidence: 0.99,
        decidedBy: "ai" as const,
        hitCount: 3,
      })),
    });

    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.source).toBe("ai");
    expect(d.classify).toHaveBeenCalled();
  });
});

describe("stage 3 :: the model", () => {
  it("files to the folder the model picked", async () => {
    const outcome = await classifyMessage(subject(), context(), deps());
    expect(outcome.folderPath).toBe("Newsletters");
    expect(outcome.source).toBe("ai");
    expect(outcome.reason).toBe("Marketing mail from a retailer");
  });

  it("gives the model the folder list and the approved roots", async () => {
    const d = deps();
    await classifyMessage(subject(), context(), d);
    const call = (d.classify as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    // Every folder except Review, which the pipeline owns.
    expect(call.folderPaths).toEqual(FOLDERS.filter((f) => f !== "Review"));
    expect(call.approvedRoots).toContain("Clients");
  });

  it("leaves the message alone when the model returns no folder", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "",
        create_new_folder: false,
        confidence: 0.9,
        reason: "Nothing fits",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.folderPath).toBeNull();
    expect(outcome.needsReview).toBe(false);
  });

  it("snaps a near-miss onto the existing folder", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Clients/Acme",
        create_new_folder: true,
        confidence: 0.95,
        reason: "Client correspondence",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.folderPath).toBe("Clients/Acme Corp");
    expect(outcome.createNewFolder).toBe(false);
  });

  it("clamps a confidence the model reports out of range", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Newsletters",
        create_new_folder: false,
        confidence: 4.2,
        reason: "Very sure indeed",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.confidence).toBe(1);
  });
});

describe("stage 4 :: the confidence gate", () => {
  it("moves at or above the threshold", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Receipts",
        create_new_folder: false,
        confidence: 0.85,
        reason: "Order confirmation",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.folderPath).toBe("Receipts");
    expect(outcome.needsReview).toBe(false);
  });

  it("routes to Review just below the threshold, keeping the suggestion", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Receipts",
        create_new_folder: false,
        confidence: 0.84,
        reason: "Might be a receipt",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);

    expect(outcome.folderPath).toBe("Review");
    expect(outcome.needsReview).toBe(true);
    expect(outcome.suggestedPath).toBe("Receipts");
    expect(outcome.reason).toBe("Might be a receipt");
  });

  it("respects a per-mailbox threshold", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Receipts",
        create_new_folder: false,
        confidence: 0.7,
        reason: "Probably a receipt",
      })),
    });

    const strict = await classifyMessage(subject(), context({ confidenceThreshold: 0.95 }), d);
    expect(strict.needsReview).toBe(true);

    const relaxed = await classifyMessage(subject(), context({ confidenceThreshold: 0.6 }), d);
    expect(relaxed.needsReview).toBe(false);
    expect(relaxed.folderPath).toBe("Receipts");
  });
});

describe("auto folder creation inside the pipeline", () => {
  const newFolder = {
    folder: "Clients/NewCo",
    create_new_folder: true,
    confidence: 0.95,
    reason: "Recurring client",
  };

  it("creates a folder once the sender has been seen enough", async () => {
    const d = deps({
      classify: vi.fn(async () => newFolder),
      countObservations: vi.fn(async () => 3),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.folderPath).toBe("Clients/NewCo");
    expect(outcome.createNewFolder).toBe(true);
  });

  it("counts the message in hand toward the threshold", async () => {
    const d = deps({
      classify: vi.fn(async () => newFolder),
      // One already filed, plus this one, meets the default minimum of 2.
      countObservations: vi.fn(async () => 1),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.createNewFolder).toBe(true);
  });

  it("sends a first sighting to Review rather than creating a folder", async () => {
    const d = deps({
      classify: vi.fn(async () => newFolder),
      countObservations: vi.fn(async () => 0),
    });
    const outcome = await classifyMessage(subject(), context(), d);

    expect(outcome.folderPath).toBe("Review");
    expect(outcome.needsReview).toBe(true);
    expect(outcome.suggestedPath).toBe("Clients/NewCo");
    expect(outcome.createNewFolder).toBe(false);
  });

  it("refuses a folder outside the approved structure, even at high confidence", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Cryptocurrency",
        create_new_folder: true,
        confidence: 0.99,
        reason: "Crypto newsletter",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);

    expect(outcome.needsReview).toBe(true);
    expect(outcome.suggestedPath).toBe("Cryptocurrency");
    expect(outcome.reason).toContain("outside the approved");
  });

  it("creates nothing when the mailbox has creation switched off", async () => {
    const d = deps({ classify: vi.fn(async () => newFolder) });
    const outcome = await classifyMessage(
      subject(),
      context({ autoCreateFolders: false }),
      d,
    );
    expect(outcome.needsReview).toBe(true);
    expect(outcome.reason).toContain("off for this mailbox");
  });
});

describe("topLevelPaths", () => {
  it("collects the distinct roots", () => {
    expect(topLevelPaths(["Clients/Acme", "Clients/Globex", "Receipts"]).sort())
      .toEqual(["Clients", "Receipts"]);
  });
});

describe("when the model misbehaves", () => {
  /**
   * Regression: a `.max(200)` on the reason field made structured-output
   * parsing throw on a slightly long sentence, and the whole classification
   * was discarded. A message must never be lost to a schema violation.
   */
  it("parks an unparseable response in Review instead of losing the message", async () => {
    const d = deps({
      classify: vi.fn(async () => {
        throw new ClassifierError("did not fit the schema");
      }),
    });

    const outcome = await classifyMessage(subject(), context(), d);

    expect(outcome.folderPath).toBe("Review");
    expect(outcome.needsReview).toBe(true);
    expect(outcome.confidence).toBe(0);
  });

  it("lets a transient API failure propagate so the queue can retry it", async () => {
    const d = deps({
      classify: vi.fn(async () => {
        throw new Error("529 overloaded");
      }),
    });

    await expect(classifyMessage(subject(), context(), d)).rejects.toThrow(
      "529 overloaded",
    );
  });
});

describe("Review is never offered to the model", () => {
  /**
   * Found against real mail: with Review in the folder list, the model filed
   * messages straight into it at high confidence. That looks like a decision
   * but is really hidden uncertainty — and it bypasses the confidence gate,
   * so nothing gets flagged for a human.
   */
  it("omits the review folder from the choices the model sees", async () => {
    const d = deps();
    await classifyMessage(subject(), context(), d);

    const offered = (d.classify as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .folderPaths as string[];
    expect(offered).not.toContain("Review");
    expect(offered).toContain("Receipts");
  });

  it("omits it whatever the review folder is named", async () => {
    const d = deps();
    await classifyMessage(
      subject(),
      context({
        folderPaths: [...FOLDERS, "Needs a look"],
        reviewFolderPath: "Needs a look",
      }),
      d,
    );

    const offered = (d.classify as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .folderPaths as string[];
    expect(offered).not.toContain("Needs a look");
  });

  it("still routes there itself when confidence falls short", async () => {
    const d = deps({
      classify: vi.fn(async () => ({
        folder: "Receipts",
        create_new_folder: false,
        confidence: 0.4,
        reason: "Not sure",
      })),
    });
    const outcome = await classifyMessage(subject(), context(), d);
    expect(outcome.folderPath).toBe("Review");
  });
});
