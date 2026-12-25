import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mailbox } from "@/lib/db/types";

/**
 * The promise this file guards: once somebody opens a message, it gets
 * sorted. Not "usually", and not "if it is recent enough" — a mailbox with
 * no push has no event to tell us a message was read, so the only thing
 * standing between that promise and silence is this listing.
 */

let listed: Array<{ id: string }> = [];
let decidedIds: string[] = [];
const listCalls: Array<Record<string, unknown>> = [];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: (_col: string, values: string[]) => {
          builder._asked = values;
          return builder;
        },
        _asked: [] as string[],
        async returns() {
          return {
            data: builder._asked
              .filter((id) => decidedIds.includes(id))
              .map((id) => ({ provider_message_id: id })),
          };
        },
      };
      return builder;
    },
  }),
}));

vi.mock("@/lib/providers", () => ({
  adapterForMailbox: () => ({
    listMessages: async (options: Record<string, unknown>) => {
      listCalls.push(options);
      const page = listed.slice(0, 100);
      listed = listed.slice(100);
      return {
        messages: page,
        nextPageToken: listed.length > 0 ? "more" : null,
        estimatedTotal: null,
      };
    },
  }),
}));

const { readButUndecidedIds } = await import("@/lib/sorting/delta");

const mailbox = { id: "mb-1", org_id: "org-1", provider: "gmail" } as Mailbox;
const many = (n: number, prefix = "m") =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }));

beforeEach(() => {
  listed = [];
  decidedIds = [];
  listCalls.length = 0;
});

describe("finding mail that has been opened", () => {
  it("asks only for read mail still in the inbox", async () => {
    listed = many(3);
    await readButUndecidedIds(mailbox, 14);

    expect(listCalls[0]).toMatchObject({ isRead: true, inboxOnly: true });
  });

  it("never looks further back than the plan allows", async () => {
    listed = many(1);
    await readButUndecidedIds(mailbox, 14);

    const since = listCalls[0].since as Date;
    const days = (Date.now() - since.getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
  });

  it("returns what still needs deciding", async () => {
    listed = many(3);
    decidedIds = ["m0", "m2"];

    expect(await readButUndecidedIds(mailbox, 14)).toEqual(["m1"]);
  });

  /**
   * The one that matters. Read mail legitimately stays in the inbox — waiting
   * in Review, or matching nothing — and it accumulates. If the cap counted
   * messages *seen* rather than messages *needing a decision*, then once that
   * pile grew past the cap the newest page would be entirely old news, and a
   * message opened a minute ago would never be looked at again.
   */
  it("still finds one new message behind a wall of settled ones", async () => {
    listed = [...many(250, "old"), { id: "just-opened" }];
    decidedIds = many(250, "old").map((m) => m.id);

    const found = await readButUndecidedIds(mailbox, 14);

    expect(found).toContain("just-opened");
  });

  it("keeps paging until it has a capful of real work", async () => {
    listed = [...many(150, "old"), ...many(60, "new")];
    decidedIds = many(150, "old").map((m) => m.id);

    const found = await readButUndecidedIds(mailbox, 14, 50);

    expect(found).toHaveLength(50);
    expect(found.every((id) => id.startsWith("new"))).toBe(true);
  });

  /** A huge mailbox must cost more calls, never an unbounded number. */
  it("gives up rather than paging for ever", async () => {
    listed = many(5_000, "old");
    decidedIds = many(5_000, "old").map((m) => m.id);

    await readButUndecidedIds(mailbox, 14, 200, 5);

    expect(listCalls.length).toBeLessThanOrEqual(5);
  });

  it("stops when the provider runs out of mail", async () => {
    listed = many(2);
    expect(await readButUndecidedIds(mailbox, 14)).toHaveLength(2);
    expect(listCalls).toHaveLength(1);
  });
});
