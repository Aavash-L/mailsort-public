import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (p: string) =>
  readFileSync(path.resolve(__dirname, "../../src", p), "utf8");

/**
 * The panic button, after it failed someone in a panic.
 *
 * A bad run misfiled several hundred messages across an evening and the
 * following morning. "Revert everything from today" put back the morning and
 * left the evening exactly where it was, because the run had started before
 * midnight — and the control itself was a grey ghost button in a corner, so
 * it took a second message to find it at all.
 */
describe("putting mail back", () => {
  const feed = src("components/mailbox/activity-feed.tsx");
  const route = src("app/api/mailbox/[mailboxId]/undo/route.ts");

  it("offers spans of time, not just the calendar day", () => {
    expect(feed).toContain("The last hour");
    expect(feed).toContain("The last 2 days");
    expect(feed).toContain("The last 7 days");
    // The old wording described a date boundary nobody was thinking in.
    expect(feed).not.toContain("Revert everything from today");
  });

  it("accepts an hours window at the api", () => {
    expect(route).toContain('z.literal("hours")');
    expect(route).toContain("MAX_UNDO_HOURS");
  });

  /** Unbounded would undo filing people accepted weeks ago. */
  it("refuses to reach back further than a week", () => {
    expect(route).toMatch(/MAX_UNDO_HOURS = 168/);
    expect(route).toContain("max(MAX_UNDO_HOURS)");
  });

  it("keeps the calendar-day option that already worked", () => {
    expect(route).toContain('z.literal("today")');
    expect(feed).toContain('"Today"');
  });

  it("puts the control where somebody in a hurry will find it", () => {
    // Was variant="ghost" in a right-aligned flex with nothing around it.
    expect(feed).toContain("Undo recent filing");
    expect(feed).toContain("Put mail back");
    expect(feed).not.toMatch(/variant="ghost"[\s\S]{0,120}scope: "today"/);
  });

  it("says how many messages actually moved", () => {
    expect(feed).toContain("result?.undone");
  });

  /** A revert moves mail; it must never look like a delete. */
  it("promises nothing is deleted", () => {
    expect(feed).toContain("Nothing is deleted");
  });
});
