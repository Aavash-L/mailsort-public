import { describe, expect, it } from "vitest";
import { isSetupUnfinished } from "@/lib/onboarding/state";

describe("a mailbox with no approved plan", () => {
  it("is sent back to setup at every stage before approval", () => {
    expect(isSetupUnfinished("pending")).toBe(true);
    expect(isSetupUnfinished("scanning")).toBe(true);
    // The case that stranded people: scanned, plan drafted, never approved.
    expect(isSetupUnfinished("planning")).toBe(true);
  });

  it("is treated as set up once the plan is approved", () => {
    expect(isSetupUnfinished("confirmed")).toBe(false);
    expect(isSetupUnfinished("backfilling")).toBe(false);
    expect(isSetupUnfinished("ready")).toBe(false);
  });
});
