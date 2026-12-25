import { describe, expect, it, beforeEach, vi } from "vitest";
import type { BillingPlan } from "@/lib/db/types";

/**
 * Limits are checked against the database at the moment of the action, never
 * against a remembered count: a downgrade, a second tab, or a half-finished
 * OAuth flow all make a cached number wrong.
 */

let plan: BillingPlan = "free";
let mailboxCount = 0;
let memberCount = 1;
let seats = 1;
let pendingInvites = 0;
let folderCount = 0;

vi.mock("@/lib/billing/stripe", () => ({
  billingFor: async () => ({ plan, seats }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: (_column: string, value: string) => {
          if (table === "invitations" && value === "pending") {
            builder._pending = true;
          }
          return builder;
        },
        neq: () => builder,
        _pending: false,
        then: undefined,
      } as Record<string, unknown> & { _pending: boolean };

      // The count lands on whichever table was asked for.
      const count =
        table === "mailboxes"
          ? mailboxCount
          : table === "memberships"
            ? memberCount
            : table === "folders"
              ? folderCount
              : pendingInvites;

      return Object.assign(builder, {
        select: () => Object.assign(builder, { count }),
        count,
        eq: () => Object.assign(builder, { count }),
        neq: () => Object.assign(builder, { count }),
        in: () => Object.assign(builder, { count }),
        then: (resolve: (v: { count: number }) => void) => resolve({ count }),
      });
    },
  }),
}));

const {
  canAddMember,
  canConnectMailbox,
  canCreateFolder,
  canCreateOrgRule,
  limitsForOrg,
} = await import("@/lib/billing/limits");

beforeEach(() => {
  plan = "free";
  mailboxCount = 0;
  memberCount = 1;
  seats = 1;
  pendingInvites = 0;
  folderCount = 0;
});

describe("mailbox limit", () => {
  it("lets a fresh free account connect its first mailbox", async () => {
    await expect(canConnectMailbox({ orgId: "o" })).resolves.toMatchObject({
      allowed: true,
    });
  });

  /** This was unenforced: a free account could connect five. */
  it("stops a free account connecting a second", async () => {
    mailboxCount = 1;
    const verdict = await canConnectMailbox({ orgId: "o" });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/one mailbox/i);
  });

  it("lets Pro connect up to three", async () => {
    plan = "pro";
    mailboxCount = 2;
    await expect(canConnectMailbox({ orgId: "o" })).resolves.toMatchObject({
      allowed: true,
    });
    mailboxCount = 3;
    await expect(canConnectMailbox({ orgId: "o" })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it("refuses a shared mailbox below Team, whatever the count", async () => {
    plan = "creator";
    const verdict = await canConnectMailbox({ orgId: "o", kind: "shared" });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/team plan/i);
  });

  it("allows a shared mailbox on Team", async () => {
    plan = "team";
    await expect(
      canConnectMailbox({ orgId: "o", kind: "shared" }),
    ).resolves.toMatchObject({ allowed: true });
  });
});

describe("member limit", () => {
  it("refuses to add anyone on a single-seat plan", async () => {
    for (const single of ["free", "pro", "creator"] as BillingPlan[]) {
      plan = single;
      const verdict = await canAddMember("o");
      expect(verdict.allowed, single).toBe(false);
      expect(verdict.reason).toMatch(/team plan/i);
    }
  });

  /**
   * Team is sold per seat, so the seats are the limit. The number in the plan
   * definition is the ceiling of what may be bought, not what has been — and
   * reading it instead of the seats let one paid seat carry ninety-nine more
   * people for free.
   */
  it("allows adding people when the seats have been paid for", async () => {
    plan = "team";
    seats = 5;
    memberCount = 2;
    await expect(canAddMember("o")).resolves.toMatchObject({ allowed: true });
  });

  it("refuses once every paid seat is taken", async () => {
    plan = "team";
    seats = 2;
    memberCount = 2;
    const verdict = await canAddMember("o");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/2 seats/);
  });

  it("counts pending invitations against the seats", async () => {
    plan = "team";
    seats = 3;
    memberCount = 2;
    pendingInvites = 1;
    await expect(canAddMember("o")).resolves.toMatchObject({ allowed: false });
  });
});

describe("folder limit", () => {
  it("lets a free account build its three folders", async () => {
    folderCount = 2;
    await expect(
      canCreateFolder({ orgId: "o", mailboxId: "mb" }),
    ).resolves.toMatchObject({ allowed: true });
  });

  /**
   * The chat box can create folders too, so the cap has to live below both it
   * and onboarding rather than in either one.
   */
  it("stops the fourth, and says what to do about it", async () => {
    folderCount = 3;
    const verdict = await canCreateFolder({ orgId: "o", mailboxId: "mb" });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/3 folders/);
    expect(verdict.reason).toMatch(/upgrade/i);
  });

  it("does not cap a paid plan", async () => {
    folderCount = 500;
    for (const paid of ["pro", "creator", "team", "enterprise"] as BillingPlan[]) {
      plan = paid;
      await expect(
        canCreateFolder({ orgId: "o", mailboxId: "mb" }),
      ).resolves.toMatchObject({ allowed: true, plan: paid });
    }
  });
});

describe("org rules", () => {
  it("are a Team feature", async () => {
    for (const lower of ["free", "pro", "creator"] as BillingPlan[]) {
      plan = lower;
      await expect(canCreateOrgRule("o")).resolves.toMatchObject({
        allowed: false,
      });
    }
    for (const higher of ["team", "enterprise"] as BillingPlan[]) {
      plan = higher;
      await expect(canCreateOrgRule("o")).resolves.toMatchObject({
        allowed: true,
      });
    }
  });
});

describe("limitsForOrg", () => {
  it("reports what a button needs to explain itself", async () => {
    mailboxCount = 1;
    const limits = await limitsForOrg("o");
    expect(limits).toMatchObject({
      plan: "free",
      sharedMailboxes: false,
      orgRules: false,
      maxFolders: 3,
      backfillWindowDays: 7,
    });
    expect(limits.mailboxes.canAdd).toBe(false);
  });

  it("opens everything up on Team", async () => {
    plan = "team";
    const limits = await limitsForOrg("o");
    expect(limits).toMatchObject({
      sharedMailboxes: true,
      orgRules: true,
      maxFolders: null,
      backfillWindowDays: 14,
    });
  });
});

describe("who can work with other people", () => {
  /**
   * The question a Pro user arrives at the Team page with. The honest answer
   * is "not on this plan", and the page has to be able to say which plan.
   */
  it("is Team and above, not Pro or Creator", async () => {
    const singleSeat: BillingPlan[] = ["free", "pro", "creator"];
    for (const single of singleSeat) {
      plan = single;
      const limits = await limitsForOrg("o");
      expect(limits.members.limit, single).toBe(1);
      expect(limits.members.canAdd, single).toBe(false);
    }

    for (const multi of ["team", "enterprise"] as BillingPlan[]) {
      plan = multi;
      const limits = await limitsForOrg("o");
      expect(limits.members.limit, multi).toBeGreaterThan(1);
    }
  });

  /** Shared mailboxes and org rules move together with seats. */
  it("unlocks shared mailboxes and org rules at the same point", async () => {
    for (const single of ["free", "pro", "creator"] as BillingPlan[]) {
      plan = single;
      const limits = await limitsForOrg("o");
      expect(limits.sharedMailboxes, single).toBe(false);
      expect(limits.orgRules, single).toBe(false);
    }
    plan = "team";
    const team = await limitsForOrg("o");
    expect(team.sharedMailboxes).toBe(true);
    expect(team.orgRules).toBe(true);
  });

  it("names the plan, so the upgrade prompt can be specific", async () => {
    plan = "pro";
    await expect(canAddMember("o")).resolves.toMatchObject({
      allowed: false,
      plan: "pro",
    });
  });
});
