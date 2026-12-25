import { createClient } from "@supabase/supabase-js";

/**
 * Sweeps up fixture accounts after a live run.
 *
 * Every suite already tidies up in its own afterAll, but a run that crashes
 * part-way — a rate limit, a killed process — leaves its user behind, and
 * those pile up in the same auth table the real users live in. This is the
 * backstop, so a failed run costs nothing later.
 *
 * The domain is the safety rail: fixtures are minted at `@mailsort.test`,
 * which cannot receive mail and which no real signup can use. Nothing outside
 * that domain is ever passed to the delete call.
 */
const FIXTURE_DOMAIN = "@mailsort.test";

export async function teardown() {
  // globalSetup runs outside setupFiles, so nothing has loaded .env.local
  // yet. Without this the sweep silently returns and the net never catches
  // anything — which is exactly what it did until someone counted the rows.
  const { config } = await import("dotenv");
  config({ path: ".env.local", quiet: true });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    console.warn("[live] teardown skipped: Supabase credentials not loaded");
    return;
  }
  // A fake key means the real .env.local was never found; sweeping with it
  // would do nothing and report success.
  if (key.includes("test_")) {
    console.warn("[live] teardown skipped: credentials look like fixtures");
    return;
  }

  const admin = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data, error } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  });
  if (error || !data) return;

  const fixtures = data.users.filter((user) =>
    user.email?.endsWith(FIXTURE_DOMAIN),
  );
  if (!fixtures.length) return;

  let swept = 0;
  for (const user of fixtures) {
    // Belt and braces: the filter above already guarantees this.
    if (!user.email?.endsWith(FIXTURE_DOMAIN)) continue;

    const { data: memberships } = await admin
      .from("memberships")
      .select("org_id")
      .eq("user_id", user.id);

    // Workspaces first: deleting the user cascades its membership away, and
    // the last-owner guard refuses that. purge_org is the path that is
    // allowed to, so the account is deletable only once its orgs are gone.
    for (const membership of memberships ?? []) {
      await admin.rpc("purge_org", { p_org_id: membership.org_id });
    }

    const { error: removed } = await admin.auth.admin.deleteUser(user.id);
    if (removed) continue;
    swept++;
  }

  if (swept) console.log(`[live] swept ${swept} leftover fixture account(s)`);
}
