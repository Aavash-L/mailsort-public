import { describe, expect, it, vi } from "vitest";
import {
  BODY_PREVIEW_LIMIT,
  CLASSIFIER_MODEL,
  ClassifierError,
  classificationSchema,
  classifyWithModel,
  describeMessage,
  folderContext,
} from "@/lib/classification/classifier";
import type { ClassificationSubject } from "@/lib/classification/types";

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
    listId: "<news.nike.com>",
    hasAttachments: true,
    currentFolderIds: ["INBOX"],
    currentFolderPaths: ["INBOX"],
    ...overrides,
  };
}

interface ParseCall {
  model: string;
  system: Array<{ text: string; cache_control?: unknown }>;
  messages: Array<{ role: string; content: string }>;
}

function fakeClient(parsed: unknown) {
  const parse = vi.fn(async (_params: ParseCall) => ({ parsed_output: parsed }));
  return { client: { messages: { parse } } as never, parse };
}

describe("classification schema", () => {
  it("accepts a well-formed classification", () => {
    expect(
      classificationSchema.parse({
        folder: "Brand Deals",
        create_new_folder: false,
        confidence: 0.91,
        reason: "Brand outreach",
      }).folder,
    ).toBe("Brand Deals");
  });

  it("rejects a confidence outside 0..1", () => {
    expect(() =>
      classificationSchema.parse({
        folder: "X",
        create_new_folder: false,
        confidence: 1.4,
        reason: "r",
      }),
    ).toThrow();
  });

  it("rejects a missing field rather than filling in a default", () => {
    expect(() =>
      classificationSchema.parse({ folder: "X", confidence: 0.9, reason: "r" }),
    ).toThrow();
  });
});

describe("describeMessage", () => {
  it("includes the facts the classifier needs", () => {
    const text = describeMessage(subject());
    expect(text).toContain("news@nike.com");
    expect(text).toContain("Nike Team");
    expect(text).toContain("nike.com");
    expect(text).toContain("Collab opportunity");
    expect(text).toContain("news.nike.com");
    expect(text).toContain("Has attachments: yes");
  });

  it("omits a preview entirely when none was fetched", () => {
    expect(describeMessage(subject())).not.toContain("Preview:");
  });

  it("includes a preview when one was fetched", () => {
    const text = describeMessage(subject({ bodyPreview: "Hi, we'd love to work" }));
    expect(text).toContain("Preview: Hi, we'd love to work");
  });

  /** The spec's 500-char ceiling, enforced at the boundary. */
  it("caps the preview at 500 characters", () => {
    const text = describeMessage(subject({ bodyPreview: "x".repeat(5000) }));
    const preview = text.split("Preview: ")[1]!;
    expect(preview).toHaveLength(BODY_PREVIEW_LIMIT);
  });

  it("copes with a message that has no subject", () => {
    expect(describeMessage(subject({ subject: null }))).toContain("Subject: (none)");
  });
});

describe("folderContext", () => {
  it("lists the folders and the roots new ones may sit under", () => {
    const text = folderContext({
      subject: subject(),
      folderPaths: ["Receipts", "Clients/Acme"],
      approvedRoots: ["Receipts", "Clients"],
    });
    expect(text).toContain("- Receipts");
    expect(text).toContain("- Clients/Acme");
    expect(text).toContain("New folders are only allowed under: Receipts, Clients");
  });

  it("says what each folder holds, not just its name", () => {
    // "Ops" or a client's initials tells the model nothing on its own.
    const text = folderContext({
      subject: subject(),
      folderPaths: ["Ops", "Clients/Acme"],
      approvedRoots: ["Ops", "Clients"],
      folderProfiles: new Map([
        ["Ops", { description: "server alerts and deploy notifications", topDomains: ["pagerduty.com", "vercel.com"] }],
      ]),
    });
    expect(text).toContain("- Ops — server alerts and deploy notifications");
    expect(text).toContain("mail from: pagerduty.com, vercel.com");
    // A folder with nothing learned about it is still offered, plainly.
    expect(text).toContain("- Clients/Acme");
  });

  it("stays quiet about roots when none are approved", () => {
    const text = folderContext({
      subject: subject(),
      folderPaths: ["Receipts"],
      approvedRoots: [],
    });
    expect(text).not.toContain("New folders are only allowed");
  });
});

describe("classifyWithModel", () => {
  const params = {
    subject: subject(),
    folderPaths: ["Receipts", "Brand Deals"],
    approvedRoots: ["Receipts", "Brand Deals"],
  };

  it("runs on Haiku — classification is high volume and low judgement", async () => {
    const { client, parse } = fakeClient({
      folder: "Brand Deals",
      create_new_folder: false,
      confidence: 0.93,
      reason: "Brand outreach",
    });

    await classifyWithModel(params, { client });
    expect(parse.mock.calls[0]![0].model).toBe(CLASSIFIER_MODEL);
    expect(CLASSIFIER_MODEL).toBe("claude-haiku-4-5");
  });

  it("caches the folder list, which is identical across a whole backfill", async () => {
    const { client, parse } = fakeClient({
      folder: "Receipts",
      create_new_folder: false,
      confidence: 0.9,
      reason: "r",
    });

    await classifyWithModel(params, { client });
    const system = parse.mock.calls[0]![0].system;

    // The stable half is cached; the per-message half is not.
    expect(system[1]!.cache_control).toEqual({ type: "ephemeral" });
    expect(system[0]!.cache_control).toBeUndefined();
    expect(system[1]!.text).toContain("Brand Deals");
  });

  it("puts only the single message in the user turn", async () => {
    const { client, parse } = fakeClient({
      folder: "Receipts",
      create_new_folder: false,
      confidence: 0.9,
      reason: "r",
    });

    await classifyWithModel(params, { client });
    const messages = parse.mock.calls[0]![0].messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]!.role).toBe("user");
    expect(messages[0]!.content).toContain("news@nike.com");
  });

  it("returns the parsed classification", async () => {
    const { client } = fakeClient({
      folder: "Brand Deals",
      create_new_folder: false,
      confidence: 0.93,
      reason: "Brand outreach",
    });
    await expect(classifyWithModel(params, { client })).resolves.toEqual({
      folder: "Brand Deals",
      create_new_folder: false,
      confidence: 0.93,
      reason: "Brand outreach",
    });
  });

  it("fails loudly when the model returns nothing parseable", async () => {
    const { client } = fakeClient(null);
    await expect(classifyWithModel(params, { client })).rejects.toBeInstanceOf(
      ClassifierError,
    );
  });
});
