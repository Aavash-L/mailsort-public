import { describe, expect, it, beforeEach, vi } from "vitest";

/**
 * A sender is only a useful signal when their mail consistently belongs in
 * one place. Plenty do not — a forwarding address, a self-forward, a mailing
 * list relay — and for those the cache does not merely guess wrong, it turns
 * the classifier off. Every message from that address goes wherever the first
 * one happened to land.
 *
 * Seen on a real mailbox: everything arrived self-forwarded from one address,
 * and a philosophy newsletter was filed under Job Search. The model had read
 * it correctly and been overruled by the cache.
 */

let row: Record<string, unknown> | null = null;
const upserts: Array<Record<string, unknown>> = [];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        async maybeSingle() {
          return { data: row, error: null };
        },
        upsert(next: Record<string, unknown>) {
          upserts.push(next);
          return Promise.resolve({ error: null });
        },
      };
      return builder;
    },
  }),
}));

const { lookupSender, rememberSender } = await import(
  "@/lib/classification/sender-cache"
);

const remember = (folderPath: string) =>
  rememberSender({
    orgId: "o", mailboxId: "mb", senderEmail: "Sam@Example.com",
    senderDomain: "example.com", folderPath, confidence: 0.95,
    decidedBy: "ai",
  });

beforeEach(() => {
  row = null;
  upserts.length = 0;
});

describe("a sender who files to one place", () => {
  it("is remembered, and answered from the cache", async () => {
    await remember("Receipts");
    expect(upserts[0]!.conflicted).toBe(false);

    row = { folder_path: "Receipts", confidence: 0.95, decided_by: "ai", hit_count: 3, conflicted: false };
    await expect(
      lookupSender({ mailboxId: "mb", senderEmail: "sam@example.com" }),
    ).resolves.toMatchObject({ folderPath: "Receipts" });
  });

  it("is not treated as a conflict when the same folder repeats", async () => {
    row = { folder_path: "Receipts", conflicted: false };
    await remember("receipts");
    expect(upserts[0]!.conflicted, "case alone is not a disagreement").toBe(false);
  });
});

describe("a sender who files to two places", () => {
  it("is marked as conflicted rather than overwritten", async () => {
    row = { folder_path: "Receipts", conflicted: false };
    await remember("Job Search");
    expect(upserts[0]!.conflicted).toBe(true);
  });

  it("stops answering, so the model decides instead", async () => {
    row = { folder_path: "Job Search", confidence: 0.99, decided_by: "ai", hit_count: 24, conflicted: true };
    await expect(
      lookupSender({ mailboxId: "mb", senderEmail: "sam@example.com" }),
    ).resolves.toBeNull();
  });

  /** Once conflicted, a later agreeing decision must not clear the flag. */
  it("stays conflicted", async () => {
    row = { folder_path: "Job Search", conflicted: true };
    await remember("Job Search");
    expect(upserts[0]!.conflicted).toBe(true);
  });
});
