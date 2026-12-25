import { describe, expect, it } from "vitest";
import { holdReason, isInInbox } from "@/lib/sorting/eligibility";

const now = new Date("2026-09-16T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

function message(over: Partial<Parameters<typeof holdReason>[0]> = {}) {
  return {
    receivedAt: daysAgo(1),
    isUnread: true,
    folderIds: ["INBOX", "UNREAD"],
    folderPaths: ["INBOX"],
    ...over,
  };
}

const asArrives = { sort_after_read: false };
const afterRead = { sort_after_read: true };

describe("sorting as mail arrives", () => {
  it("sorts unread mail straight away", () => {
    expect(holdReason(message(), asArrives, { now, windowDays: 14 })).toBeNull();
  });
});

describe("sorting after it has been read", () => {
  it("leaves unread mail in the inbox", () => {
    expect(holdReason(message(), afterRead, { now, windowDays: 14 })).toBe("unread");
  });

  it("sorts it once it has been read", () => {
    const read = message({ isUnread: false, folderIds: ["INBOX"] });
    expect(holdReason(read, afterRead, { now, windowDays: 14 })).toBeNull();
  });

  /** They opened it and filed it themselves; that was their call. */
  it("leaves alone a read message the person already moved", () => {
    const moved = message({ isUnread: false, folderIds: ["Label_9"], folderPaths: ["Clients"] });
    expect(holdReason(moved, afterRead, { now, windowDays: 14 })).toBe("not_in_inbox");
  });

  it("recognises an Outlook inbox by its path", () => {
    expect(isInInbox({ folderIds: ["AAMkAD..."], folderPaths: ["Inbox"] })).toBe(true);
    expect(isInInbox({ folderIds: ["AAMkAE..."], folderPaths: ["Clients/Acme"] })).toBe(false);
  });
});

describe("the catch-up window", () => {
  /** Opening a three-month-old unread email must not get it filed. */
  it("never touches mail older than the plan allows, in either mode", () => {
    const old = message({ receivedAt: daysAgo(90), isUnread: false });
    expect(holdReason(old, asArrives, { now, windowDays: 14 })).toBe("outside_window");
    expect(holdReason(old, afterRead, { now, windowDays: 14 })).toBe("outside_window");
  });

  it("uses the plan's own window", () => {
    const tenDays = message({ receivedAt: daysAgo(10) });
    expect(holdReason(tenDays, asArrives, { now, windowDays: 7 })).toBe("outside_window");
    expect(holdReason(tenDays, asArrives, { now, windowDays: 14 })).toBeNull();
  });

  it("treats an unknown receipt time as too old", () => {
    const unknown = message({ receivedAt: new Date(0) });
    expect(holdReason(unknown, asArrives, { now, windowDays: 14 })).toBe("outside_window");
  });
});

/**
 * The button somebody presses after making new folders. It answers the
 * complaint that started it: "I'm putting them into folders nd they are not
 * going inside the folder" — a mailbox sorting after reading holds every
 * unread message forever, so a 386-message inbox never moves.
 */
describe("sorting the inbox on request", () => {
  const resort = { now, windowDays: 14, mode: "resort" as const };

  it("files unread mail even when the mailbox sorts after reading", () => {
    expect(holdReason(message(), afterRead, resort)).toBeNull();
  });

  it("files unread mail on a mailbox that sorts as it arrives", () => {
    expect(holdReason(message(), asArrives, resort)).toBeNull();
  });

  /** "Sort my inbox" is a promise about the inbox, not about the archive. */
  it("leaves alone mail the person has already filed themselves", () => {
    const filed = message({ folderIds: ["Label_9"], folderPaths: ["Clients"] });
    expect(holdReason(filed, asArrives, resort)).toBe("not_in_inbox");
    expect(holdReason(filed, afterRead, resort)).toBe("not_in_inbox");
  });

  /** The window is load-bearing for the pitch; a button cannot widen it. */
  it("still refuses anything older than the catch-up window", () => {
    const old = message({ receivedAt: daysAgo(30) });
    expect(holdReason(old, asArrives, resort)).toBe("outside_window");
    expect(holdReason(old, afterRead, resort)).toBe("outside_window");
  });
});
