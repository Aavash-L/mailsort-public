import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { TEMPLATES, TEMPLATE_LIST, templateById } from "@/lib/onboarding/templates";

const MIGRATIONS = path.resolve(__dirname, "../supabase/migrations");
const sql = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(path.join(MIGRATIONS, f), "utf8"))
  .join("\n");

describe("team invariants, enforced in the database", () => {
  /**
   * An org with no owner cannot be administered by anyone, and RLS would lock
   * every member out of their own data. This has to be a database guarantee,
   * not something the API remembers to check.
   */
  it("refuses to let the last owner be demoted or removed", () => {
    expect(sql).toContain("An organisation must keep at least one owner");
    expect(sql).toContain("create trigger memberships_protect_last_owner");
    expect(sql).toMatch(/before update or delete on public\.memberships/);
  });

  it("checks an invitation is addressed to the person accepting it", () => {
    expect(sql).toContain("That invitation was sent to a different address");
  });

  it("expires invitations rather than honouring old links", () => {
    expect(sql).toContain("That invitation has expired");
    expect(sql).toMatch(/expires_at\s+timestamptz not null default now\(\) \+ interval/);
  });

  it("keys invitations on a random token, not the guessable row id", () => {
    expect(sql).toMatch(/token\s+text not null unique/);
  });

  it("allows only one live invitation per address per org", () => {
    expect(sql).toContain("create unique index invitations_pending_idx");
    expect(sql).toMatch(/where status = 'pending'/);
  });

  it("restricts invitations to org admins", () => {
    expect(sql).toContain("create policy invitations_select on public.invitations");
    expect(sql).toMatch(/using \(public\.auth_is_org_admin\(org_id\)\)/);
  });

  it("grants the membership-writing helpers only to signed-in callers", () => {
    expect(sql).toContain("revoke all on function public.accept_invitation(text) from public, anon;");
    expect(sql).toContain("grant execute on function public.accept_invitation(text) to authenticated, service_role;");
  });

  it("creates a team org with its creator as owner and a free plan", () => {
    const fn = sql.slice(sql.indexOf("create or replace function public.create_team_org"));
    expect(fn).toContain("'owner'");
    expect(fn).toContain("is_personal");
    expect(fn).toContain("insert into public.billing");
  });
});

describe("templates", () => {
  it("covers the four audiences from the brief", () => {
    expect(TEMPLATE_LIST.map((t) => t.id).sort()).toEqual([
      "accountant", "business", "creator", "personal",
    ]);
  });

  it("gives the creator template the folders creators actually need", () => {
    const paths = TEMPLATES.creator.plan.folders.map((f) => f.path);
    expect(paths).toContain("Brand Deals");
    expect(paths).toContain("Collabs");
    expect(paths).toContain("Payments");
    expect(paths).toContain("Fan Mail");
    expect(paths).toContain("Scams");
  });

  it("files scams rather than deleting them", () => {
    const scams = TEMPLATES.creator.plan.folders.find((f) => f.path === "Scams");
    expect(scams?.description).toMatch(/nothing is deleted/i);
  });

  it("nests client work under a single parent in both client templates", () => {
    for (const id of ["accountant", "business"] as const) {
      expect(TEMPLATES[id].plan.folders.map((f) => f.path)).toContain("Clients");
    }
  });

  it("resolves a template by id and rejects an unknown one", () => {
    expect(templateById("creator")?.id).toBe("creator");
    expect(templateById("nonsense")).toBeNull();
  });
});
