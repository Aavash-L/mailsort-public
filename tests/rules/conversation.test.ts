import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({}) }));
vi.mock("@/lib/providers", () => ({ adapterForMailbox: () => ({}) }));

const { conversationFor, MAX_HISTORY_TURNS } = await import("@/lib/rules/editor");

describe("the assistant conversation", () => {
  it("sends a first message on its own", () => {
    expect(conversationFor([], "Put Stripe in Payments")).toEqual([
      { role: "user", content: "Put Stripe in Payments" },
    ]);
  });

  it("keeps earlier turns so a follow-up makes sense", () => {
    const turns = conversationFor(
      [
        { role: "user", content: "Put Stripe in Payments" },
        { role: "assistant", content: "I'll add a rule for stripe.com → Payments." },
      ],
      "Actually call the folder Money",
    );
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(turns.at(-1)?.content).toBe("Actually call the folder Money");
  });

  /** The browser sends this; a doctored history must not break the call. */
  it("repairs a history that does not alternate or starts wrongly", () => {
    const turns = conversationFor(
      [
        { role: "assistant", content: "stray" },
        { role: "user", content: "one" },
        { role: "user", content: "two" },
        { role: "assistant", content: "reply" },
        { role: "user", content: "dangling" },
        { role: "assistant", content: "   " },
      ],
      "latest",
    );
    expect(turns).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "reply" },
      { role: "user", content: "latest" },
    ]);
  });

  it("caps how much history is sent", () => {
    const long = Array.from({ length: 50 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `turn ${i}`,
    }));
    const turns = conversationFor(long, "latest");
    expect(turns.length).toBeLessThanOrEqual(MAX_HISTORY_TURNS + 1);
    expect(turns[0].role).toBe("user");
    expect(turns.at(-1)?.content).toBe("latest");
  });
});

describe("questions about the mail itself", () => {
  const base = { reply: "Looking.", create: [], delete_rule_names: [], folder_operations: [] };

  it("hands over the dates only when the model asked to read mail", async () => {
    const { mailLookupOf } = await import("@/lib/rules/editor");
    expect(
      mailLookupOf({
        ...base,
        mail_lookup: { needed: true, from_date: "2026-09-30", to_date: "2026-09-30" },
      }),
    ).toEqual({ fromDate: "2026-09-30", toDate: "2026-09-30" });
    expect(
      mailLookupOf({ ...base, mail_lookup: { needed: false, from_date: "", to_date: "" } }),
    ).toBeNull();
  });
});
