import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const route = readFileSync(
  path.resolve(
    __dirname,
    "../../src/app/api/onboarding/[mailboxId]/confirm/route.ts",
  ),
  "utf8",
);

/**
 * Confirming has two halves: applying the plan, and asking the queue to start
 * working. Only the first one is the user's setup. Conflating them told
 * someone their setup had failed when seven folders, eight rules and live
 * sorting had all been created perfectly.
 */
describe("confirming a plan", () => {
  it("does not fail the request when the queue is unreachable", () => {
    const enqueue = route.slice(route.indexOf("let queued = true"));
    expect(enqueue).toContain("try {");
    expect(enqueue).toContain("catch");
    // The catch must not rethrow, or the outer handler marks setup failed.
    const body = enqueue.slice(enqueue.indexOf("catch"), enqueue.indexOf("return"));
    expect(body).not.toContain("throw");
  });

  it("reports whether the queue was reached, rather than hiding it", () => {
    expect(route).toContain("ok: true, queued");
  });

  it("records the backfill before trying to enqueue it", () => {
    const insertAt = route.indexOf('.from("backfill_jobs")');
    const sendAt = route.indexOf("inngest.send");
    expect(insertAt).toBeGreaterThan(-1);
    expect(sendAt).toBeGreaterThan(insertAt);
  });

  it("still fails loudly when the plan itself cannot be applied", () => {
    // applyPlan stays outside the tolerant block; a folder that cannot be
    // created is a genuine failure the user needs to know about.
    const applyAt = route.indexOf("await applyPlan");
    const tolerantAt = route.indexOf("let queued = true");
    expect(applyAt).toBeLessThan(tolerantAt);
    expect(route).toContain('status: "failed"');
  });
});
