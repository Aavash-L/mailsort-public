import { describe, expect, it, beforeEach, vi } from "vitest";

/**
 * A badge in the app is no use for this. The product's whole promise is that
 * you stop visiting it, so sorting quietly stopping reads as the product
 * being broken — the person finds out when their inbox is a mess again.
 */

let mailbox: Record<string, unknown> | null = null;
let owner: Record<string, unknown> | null = null;
let alertIsFirst = true;
const sent: Array<{ to: string; subject: string; text: string }> = [];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        async maybeSingle() {
          return { data: table === "mailboxes" ? mailbox : owner, error: null };
        },
      };
      return builder;
    },
    rpc: async () => ({ data: alertIsFirst, error: null }),
  }),
}));

vi.mock("@/lib/email/send", () => ({
  sendEmail: async (m: { to: string; subject: string; text: string }) => {
    sent.push(m);
    return true;
  },
}));

const { notifyNeedsReauth } = await import("@/lib/mailboxes/notify");

beforeEach(() => {
  sent.length = 0;
  alertIsFirst = true;
  mailbox = {
    id: "mb-1", user_id: "u1", provider: "gmail",
    email_address: "sam@example.com", connected_at: "2026-09-01T00:00:00Z",
  };
  owner = { email: "sam@example.com", full_name: "Sam Rivers" };
});

describe("the disconnection notice", () => {
  it("says what broke, that nothing was lost, and how to fix it", async () => {
    await notifyNeedsReauth("mb-1");

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("sam@example.com");
    expect(sent[0]!.subject).toContain("sam@example.com");
    expect(sent[0]!.text).toMatch(/nothing has been lost|nothing has moved/i);
    expect(sent[0]!.text).toContain("/app/mailbox/mb-1");
    // Name the provider, since that is where the permission was withdrawn.
    expect(sent[0]!.text).toContain("Google");
  });

  it("names Microsoft for an Outlook mailbox", async () => {
    mailbox = { ...mailbox, provider: "outlook" };
    await notifyNeedsReauth("mb-1");
    expect(sent[0]!.text).toContain("Microsoft");
  });

  /** A dead token fails on every sweep; this must not become hourly mail. */
  it("goes out once per disconnection, not once per failure", async () => {
    alertIsFirst = false;
    await notifyNeedsReauth("mb-1");
    expect(sent).toHaveLength(0);
  });

  it("says nothing when there is nobody to tell", async () => {
    owner = null;
    await notifyNeedsReauth("mb-1");
    expect(sent).toHaveLength(0);
  });

  it("says nothing about a mailbox that no longer exists", async () => {
    mailbox = null;
    await notifyNeedsReauth("gone");
    expect(sent).toHaveLength(0);
  });
});
