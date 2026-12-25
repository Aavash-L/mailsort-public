import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { proposeRuleChange } from "@/lib/rules/editor";
import type { Mailbox } from "@/lib/db/types";

/**
 * Two paths that had never run: turning a plain-English instruction into
 * rules, and deleting everything. Both are things a user does once and
 * expects to work the first time.
 */
const LIVE = process.env.MAILSORT_LIVE === "1" && !!process.env.ANTHROPIC_API_KEY;

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

describe.skipIf(!LIVE)("plain-English rule editing", () => {
  let mailbox: Mailbox;

  beforeAll(async () => {
    const { data } = await admin
      .from("mailboxes")
      .select("*")
      .eq("provider", "gmail")
      .eq("status", "active")
      .limit(1)
      .returns<Mailbox[]>();
    mailbox = data![0]!;
  }, 60_000);

  it("turns an instruction into a rule aimed at a real folder", async () => {
    // A sender the onboarding plan did not already write a rule for.
    const proposal = await proposeRuleChange({
      mailbox,
      instruction: "Put anything from Doordash in Shopping & Deals.",
    });

    expect(proposal.reply.length).toBeGreaterThan(0);
    expect(proposal.create.length).toBeGreaterThan(0);

    const rule = proposal.create[0]!;
    expect(rule.folder_path.toLowerCase()).toContain("shopping");
    expect(rule.conditions.length).toBeGreaterThan(0);
    expect(
      rule.conditions.some((c) =>
        String(c.value).toLowerCase().includes("doordash"),
      ),
    ).toBe(true);
  }, 180_000);

  /**
   * Onboarding already wrote a Chase rule. Writing a second one that does the
   * same thing is how a rule list becomes unreadable.
   */
  it("declines to duplicate a rule that already covers the instruction", async () => {
    const proposal = await proposeRuleChange({
      mailbox,
      instruction: "Put anything from Chase in Finance.",
    });
    expect(proposal.create.length).toBe(0);
    expect(proposal.reply.toLowerCase()).toMatch(/already|exists/);
  }, 180_000);

  /** One rule matching several values, not several near-identical rules. */
  it("folds a list into a single rule", async () => {
    const proposal = await proposeRuleChange({
      mailbox,
      instruction:
        "Anything from LinkedIn, Lensa or bebee should go to Job Search.",
    });
    expect(proposal.create.length).toBeLessThanOrEqual(2);
  }, 180_000);

  /** Not every instruction deserves a rule; the classifier already judges. */
  it("declines to invent a rule for something requiring judgement", async () => {
    const proposal = await proposeRuleChange({
      mailbox,
      instruction: "Try to put important things somewhere I'll see them.",
    });
    expect(proposal.reply.length).toBeGreaterThan(0);
    expect(proposal.create.length).toBe(0);
  }, 180_000);
});

describe.skipIf(!LIVE)("deleting everything", () => {
  let userId: string | null = null;
  let orgId: string | null = null;
  const email = `verify-delete-${Date.now()}@mailsort.test`;

  beforeAll(async () => {
    const created = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    userId = created.data!.user!.id;

    const { data } = await admin
      .from("memberships")
      .select("org_id")
      .eq("user_id", userId)
      .single<{ org_id: string }>();
    orgId = data!.org_id;

    // Give the org something to lose: a mailbox, a folder, a rule, a decision.
    const { data: mb } = await admin
      .from("mailboxes")
      .insert({
        org_id: orgId,
        user_id: userId,
        provider: "gmail",
        email_address: email,
        provider_account_id: `acct-${Date.now()}`,
      })
      .select("id")
      .single<{ id: string }>();

    const { data: secret } = await admin.rpc("vault_store_secret", {
      p_secret: "a-refresh-token-that-must-not-survive",
      p_name: `verify-delete-${Date.now()}`,
      p_description: "deletion test",
    });

    await admin.from("oauth_tokens").insert({
      org_id: orgId,
      mailbox_id: mb!.id,
      provider: "gmail",
      refresh_token_secret_id: secret as unknown as string,
    });

    const { data: folder } = await admin
      .from("folders")
      .insert({
        org_id: orgId,
        mailbox_id: mb!.id,
        name: "Receipts",
        path: "Receipts",
        provider_folder_id: "Label_test",
      })
      .select("id")
      .single<{ id: string }>();

    await admin.from("email_decisions").insert({
      org_id: orgId,
      mailbox_id: mb!.id,
      provider_message_id: "msg-1",
      source: "ai",
      to_folder_id: folder!.id,
      to_folder_path: "Receipts",
      status: "applied",
    });
  }, 120_000);

  afterAll(async () => {
    // Both are best effort: the test may already have purged the org.
    try {
      if (userId) await admin.auth.admin.deleteUser(userId);
      if (orgId) await admin.rpc("purge_org", { p_org_id: orgId });
    } catch {
      // already gone
    }
  });

  it("set up an account with data worth deleting", async () => {
    const { count } = await admin
      .from("email_decisions")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId!);
    expect(count).toBe(1);
  });

  /**
   * The token is the part that matters. A row nobody can read is a nuisance;
   * a live OAuth grant nobody can revoke is a security problem.
   */
  it("destroys the Vault secret, not just the row pointing at it", async () => {
    const { data: before } = await admin
      .from("oauth_tokens")
      .select("refresh_token_secret_id")
      .eq("org_id", orgId!)
      .single<{ refresh_token_secret_id: string }>();
    const secretId = before!.refresh_token_secret_id;

    const { data: readable } = await admin.rpc("vault_read_secret", {
      p_id: secretId,
    });
    expect(readable).toBe("a-refresh-token-that-must-not-survive");

    await admin.rpc("purge_org", { p_org_id: orgId! });

    const { data: gone } = await admin.rpc("vault_read_secret", {
      p_id: secretId,
    });
    expect(gone).toBeNull();
  }, 60_000);

  it("leaves nothing behind in any table", async () => {
    for (const table of [
      "mailboxes",
      "oauth_tokens",
      "folders",
      "rules",
      "email_decisions",
      "billing",
      "memberships",
    ] as const) {
      const { count } = await admin
        .from(table)
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgId!);
      expect(count, `${table} still has rows`).toBe(0);
    }

    const { count: orgs } = await admin
      .from("orgs")
      .select("id", { count: "exact", head: true })
      .eq("id", orgId!);
    expect(orgs).toBe(0);
  }, 60_000);
});
