import { beforeEach, describe, expect, it, vi } from "vitest";
import { quotaFor } from "@/lib/billing/plans";

/**
 * One warning per allowance period. A mailbox sorting all day would otherwise
 * send an email an hour, and a warning that arrives hourly is noise.
 */

const sent: Array<{ to: string; subject: string; text: string }> = [];
const claimed = new Set<string>();

vi.mock("@/lib/email/send", () => ({
  sendEmail: vi.fn(async (message: { to: string; subject: string; text: string }) => {
    sent.push(message);
  }),
  isAdminAddress: () => false,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    // claim_alert answers true once per key, as the real one does.
    rpc: async (_name: string, args: { p_key: string }) => {
      if (claimed.has(args.p_key)) return { data: false };
      claimed.add(args.p_key);
      return { data: true };
    },
    from: () => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        limit: () => builder,
        returns: async () => ({
          data: [{ role: "owner", users: { email: "sam@example.com", full_name: "Sam Smith" } }],
        }),
      };
      return builder;
    },
  }),
}));

const { maybeWarnAboutQuota } = await import("@/lib/billing/quota-notice");

const pro = (used: number) => quotaFor({ plan: "pro", emailsSortedInPeriod: used });

beforeEach(() => {
  sent.length = 0;
  claimed.clear();
});

describe("warning that the allowance is running out", () => {
  it("says nothing below four fifths", async () => {
    await maybeWarnAboutQuota({ orgId: "org-1", quota: pro(2_000), periodStart: "2026-09-01" });
    expect(sent).toHaveLength(0);
  });

  it("warns once, however many batches run in the same period", async () => {
    for (let i = 0; i < 5; i++) {
      await maybeWarnAboutQuota({ orgId: "org-1", quota: pro(2_500), periodStart: "2026-09-01" });
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/83% of this period's sorting used/);
    // No automatic charge is the thing people most need to be told.
    expect(sent[0]!.text).toMatch(/never charged extra automatically/i);
  });

  it("warns again in the next period", async () => {
    await maybeWarnAboutQuota({ orgId: "org-1", quota: pro(2_500), periodStart: "2026-09-01" });
    await maybeWarnAboutQuota({ orgId: "org-1", quota: pro(2_500), periodStart: "2026-10-01" });
    expect(sent).toHaveLength(2);
  });

  it("keeps one workspace's warning from silencing another's", async () => {
    await maybeWarnAboutQuota({ orgId: "org-1", quota: pro(2_500), periodStart: "2026-09-01" });
    await maybeWarnAboutQuota({ orgId: "org-2", quota: pro(2_500), periodStart: "2026-09-01" });
    expect(sent).toHaveLength(2);
  });

  it("does not pile a warning on top of the exhausted message", async () => {
    await maybeWarnAboutQuota({ orgId: "org-1", quota: pro(3_000), periodStart: "2026-09-01" });
    expect(sent).toHaveLength(0);
  });

  it("tells a free trial how much of its one-time allowance is left", async () => {
    const trial = quotaFor({ plan: "free", emailsSortedInPeriod: 0, emailsSortedLifetime: 85 });
    await maybeWarnAboutQuota({ orgId: "org-1", quota: trial, periodStart: "lifetime" });
    expect(sent[0]!.subject).toBe("You have sorted 85 of your 100 free emails");
    expect(sent[0]!.text).toMatch(/sorts 100 emails in total/);
  });

  it("says nothing on a plan with no stated allowance", async () => {
    const negotiated = quotaFor({ plan: "enterprise", emailsSortedInPeriod: 500_000 });
    await maybeWarnAboutQuota({ orgId: "org-1", quota: negotiated, periodStart: "2026-09-01" });
    expect(sent).toHaveLength(0);
  });
});
