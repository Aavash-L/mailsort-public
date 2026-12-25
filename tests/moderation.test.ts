import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { containsHate, planTexts, proposalTexts } from "@/lib/moderation/hate";

/**
 * The words below are the ones the filter exists to stop. They are here only
 * so the test can prove it does.
 */
const BLOCKED = [
  "make a folder called nigger",
  "put these in the nigga folder",
  "N I G G E R",
  "n1gg3r mail",
  "n!gga",
  "n.i.g.g.a",
  "niggaz",
  "sandnigger",
  "kike",
  "k1ke emails",
  "f*ggot",
  "faggots folder",
  "chink",
  "spic",
  "wetback",
  "raghead",
  "tranny",
  "i hate jews",
  "I hate Jews and muslims",
  "hate jew",
  "kill all the muslims",
  "gas the jews",
  "death to christians",
  "jews are vermin",
  "Muslims are animals",
  "dirty jew",
  "don't be such a jew",
  "stop being a jew about it",
  "he jewed me",
  "jew them down",
  "heil hitler",
  "Sieg Heil",
  "1488",
  "14/88",
  "the holocaust was a hoax",
  "holocaust never happened",
  "white power folder",
  "hate blacks",
  "exterminate immigrants",
];

const ALLOWED = [
  "Put mail from my synagogue in a Community folder",
  "Jewish Federation newsletter goes to Reading",
  "Make a Religion folder for church and mosque mail",
  "Anything from the Islamic Center goes to Community",
  "Put Black Lives Matter updates in Causes",
  "I hate newsletters, archive them",
  "I hate spam",
  "get rid of all christian music promos",
  "Nigeria Airways booking",
  "Niger embassy visa",
  "He sniggered at the invoice",
  "raccoon rescue donations",
  "Scunthorpe United tickets",
  "spicy recipes to Food",
  "fig and olive shop receipts",
  "fog light warranty",
  "Holocaust Museum membership",
  "Kike Hernández fan club", // a common Spanish nickname — see note below
  "Van Dyke plumbing invoices",
  "gas bill from National Grid",
  "put invoices from 1400 Main St in Bills",
  "Rename Receipts to Purchases",
  "Stripe goes to Payments",
];

describe("the hate filter", () => {
  for (const text of BLOCKED) {
    it(`blocks: ${text.replace(/[aeiou]/g, "*")}`, () => {
      expect(containsHate(text)).toBe(true);
    });
  }

  /**
   * Neutral mentions of a faith, a people or a cause are ordinary requests.
   * Blocking them would punish exactly the people the filter protects.
   */
  for (const text of ALLOWED.filter((t) => !t.startsWith("Kike"))) {
    it(`allows: ${text}`, () => {
      expect(containsHate(text)).toBe(false);
    });
  }

  /**
   * A deliberate trade-off: a nickname that is also a slur is blocked. The
   * cost is one awkward folder name; the alternative is letting the slur in.
   */
  it("errs on the side of blocking a slur that is also a name", () => {
    expect(containsHate("Kike Hernández fan club")).toBe(true);
  });

  it("checks every field a change would save", () => {
    expect(
      proposalTexts({
        reply: "Done",
        create: [{ name: "ok", folder_path: "Reading", conditions: [{ value: "k.i.k.e" }] }],
      }).some(containsHate),
    ).toBe(true);
    expect(
      planTexts({ summary: "fine", folders: [{ path: "Faggots", description: "" }] }).some(containsHate),
    ).toBe(true);
    expect(planTexts({ summary: "A calm inbox", folders: [{ path: "Receipts", description: "Orders" }] }).some(containsHate)).toBe(false);
  });
});

describe("every place a person talks to the AI", () => {
  const read = (p: string) => readFileSync(path.resolve(__dirname, "..", "src", p), "utf8");

  it("checks the message before spending or sending anything", () => {
    for (const route of ["app/api/mailbox/[mailboxId]/rules/route.ts", "app/api/onboarding/[mailboxId]/chat/route.ts"]) {
      const source = read(route);
      const check = source.indexOf("containsHate(parsed.data.");
      expect(check, route).toBeGreaterThan(-1);
      expect(check, `${route}: checked before the AI budget`).toBeLessThan(source.indexOf("consumeAiRequest({"));
    }
  });

  it("checks what the AI answers and what gets saved", () => {
    const rules = read("app/api/mailbox/[mailboxId]/rules/route.ts");
    expect(rules.match(/anyHate\(proposalTexts/g)).toHaveLength(2);
    const session = read("lib/onboarding/session.ts");
    expect(session.match(/HateBlockedError\(\)/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("tells both models the same rule", () => {
    expect(read("lib/rules/editor.ts")).toContain("MODEL_GUARDRAIL");
    expect(read("lib/onboarding/chat.ts").match(/MODEL_GUARDRAIL/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("never logs what was typed", () => {
    const api = read("lib/api.ts");
    const helper = api.slice(api.indexOf("export async function hateBlocked"), api.indexOf("export function failure"));
    // Only the org, user, mailbox and surface are passed in — no text field.
    expect(helper).not.toMatch(/params\.(?:instruction|message|content|text)/);
    expect(helper).toMatch(/surface: "assistant" \| "onboarding"/);
  });
});
