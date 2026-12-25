import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (p: string) =>
  readFileSync(path.resolve(__dirname, "../../src", p), "utf8");

/**
 * Starting over is the answer to "I deleted my folders and it still sorts
 * into the old ones". The behaviour that has to hold is mostly about what it
 * does *not* do: it must not touch the mail account, and it must not throw
 * away the connection, because on Gmail reconnecting spends one of a hundred
 * OAuth slots that never come back.
 */
describe("setting a mailbox up again", () => {
  const route = src("app/api/mailbox/[mailboxId]/start-over/route.ts");

  it("never destroys the connection or its tokens", () => {
    expect(route).not.toMatch(/oauth_tokens|purge_mailbox_secrets|vault_delete/);
    expect(route).not.toMatch(/\.delete\(\)/);
  });

  it("never asks the provider to change anything", () => {
    expect(route).not.toMatch(/createFolder|deleteFolder|renameFolder|moveOrLabel/);
  });

  /** A half-rewritten plan must not be filed against. */
  it("pauses sorting while the plan is being redone", () => {
    expect(route).toContain("sort_enabled: false");
  });

  /** Otherwise the old plan and old conversation resurface as if current. */
  it("clears the previous plan and conversation", () => {
    expect(route).toContain("plan: null");
    expect(route).toContain("messages: []");
  });

  it("refuses while a catch-up is still filing against the old plan", () => {
    expect(route).toContain("activeJobFor");
  });

  it("puts the mailbox back into setup rather than leaving it ready", () => {
    expect(route).toContain('onboarding_state: "pending"');
  });
});

/**
 * The part that actually fixes the complaint. Approving a new plan has to
 * reconsider mail the old plan already decided on, or somebody who rebuilds
 * their folders watches the catch-up run and file nothing into them.
 */
describe("the catch-up after a repeat setup", () => {
  const confirm = src("app/api/onboarding/[mailboxId]/confirm/route.ts");

  it("runs as a re-sort when the mailbox has caught up before", () => {
    expect(confirm).toContain('"resort" : "initial"');
    expect(confirm).toContain("backfill_jobs");
  });

  it("still runs a plain first pass for a brand new mailbox", () => {
    expect(confirm).toContain("previousRuns");
  });
});
