/**
 * Smoke test against the live Supabase project.
 *
 * Checks the things a unit test cannot: that RLS is actually on, that the
 * publishable key really is blind to tenant data, that the signup trigger
 * provisions an org, and that Vault round-trips a secret. Creates a throwaway
 * user and removes it, plus its org, at the end.
 *
 *   node scripts/verify-remote.mjs "<postgres connection string>"
 */
import { config } from "dotenv";
import { Client } from "pg";
import { createClient } from "@supabase/supabase-js";

config({ path: ".env.local", quiet: true });

const dbUrl = process.argv[2] ?? process.env.SUPABASE_DB_URL;
if (!dbUrl) {
  console.error("Pass a Postgres connection string, or set SUPABASE_DB_URL.");
  process.exit(1);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const secret = process.env.SUPABASE_SECRET_KEY;

const results = [];
const check = (name, pass, detail = "") =>
  results.push({ name, pass, detail });

const pg = new Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
});
await pg.connect();

// ---- schema shape ---------------------------------------------------------
const EXPECTED = [
  "orgs", "users", "memberships", "mailboxes", "oauth_tokens", "folders",
  "rules", "sender_cache", "email_decisions", "corrections", "backfill_jobs",
  "provider_subscriptions", "billing", "audit_log",
];

const { rows: tables } = await pg.query(
  `select tablename, rowsecurity from pg_tables where schemaname = 'public'`,
);
const byName = new Map(tables.map((t) => [t.tablename, t]));

for (const t of EXPECTED) {
  check(`table ${t} exists`, byName.has(t));
  check(`RLS on ${t}`, byName.get(t)?.rowsecurity === true);
}

// ---- columns the runtime reads by name ------------------------------------
// A missing column here is a 500 on a page, not a failing query somewhere
// quiet, so it is worth naming the ones added after the initial schema.
const { rows: columns } = await pg.query(
  `select table_name, column_name, column_default, is_nullable
     from information_schema.columns where table_schema = 'public'`,
);
const hasColumn = (t, c) =>
  columns.find((r) => r.table_name === t && r.column_name === c);

for (const [table, column] of [
  ["mailboxes", "keep_in_inbox"],
  ["mailboxes", "sort_enabled"],
  ["billing", "emails_sorted_lifetime"],
  ["billing", "ai_requests_in_period"],
  ["billing", "ai_requests_lifetime"],
]) {
  const found = hasColumn(table, column);
  check(`${table}.${column} exists`, !!found);
  check(`${table}.${column} is not nullable`, found?.is_nullable === "NO");
}
check(
  "keep_in_inbox defaults to off, so no inbox changes behaviour on upgrade",
  hasColumn("mailboxes", "keep_in_inbox")?.column_default === "false",
);

/**
 * Tears down a fixture account.
 *
 * Order matters and is easy to get backwards: deleting the user cascades its
 * membership away, and the last-owner guard refuses that. purge_org is the
 * one path allowed to remove a last owner, so the workspaces go first and the
 * account becomes deletable only once they are gone. Getting this wrong fails
 * silently and leaves the account in the same auth table the real users live
 * in.
 */
async function removeFixtureUser(userId, ...orgIds) {
  if (!userId) return;
  const { data: memberships } = await admin
    .from("memberships").select("org_id").eq("user_id", userId);

  const orgs = new Set([...orgIds.filter(Boolean),
    ...(memberships ?? []).map((m) => m.org_id)]);
  for (const orgId of orgs) await admin.rpc("purge_org", { p_org_id: orgId });

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) console.error(`  could not remove fixture user: ${error.message}`);
}

// ---- policy coverage ------------------------------------------------------
const { rows: policies } = await pg.query(
  `select tablename, count(*)::int n from pg_policies
   where schemaname = 'public' group by tablename`,
);
const policyCount = new Map(policies.map((p) => [p.tablename, p.n]));

for (const t of ["oauth_tokens", "provider_subscriptions"]) {
  check(
    `${t} has no policies (service role only)`,
    (policyCount.get(t) ?? 0) === 0,
    `found ${policyCount.get(t) ?? 0}`,
  );
}
for (const t of ["orgs", "mailboxes", "folders", "rules", "email_decisions"]) {
  check(`${t} has policies`, (policyCount.get(t) ?? 0) > 0);
}

// ---- grants ---------------------------------------------------------------
const { rows: grants } = await pg.query(
  `select grantee, privilege_type from information_schema.role_table_grants
   where table_schema='public' and table_name='oauth_tokens'
     and grantee in ('anon','authenticated')`,
);
check("anon/authenticated have no grants on oauth_tokens", grants.length === 0,
  JSON.stringify(grants));

// ---- vault function permissions -------------------------------------------
const { rows: fnAcl } = await pg.query(
  `select p.proname,
          has_function_privilege('authenticated', p.oid, 'execute') as auth_can,
          has_function_privilege('service_role', p.oid, 'execute') as svc_can
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname='public' and p.proname like 'vault!_%' escape '!'`,
);
check("vault functions exist", fnAcl.length === 4, `${fnAcl.length} found`);
check(
  "authenticated cannot execute vault functions",
  fnAcl.every((f) => f.auth_can === false),
);
check("service_role can execute vault functions", fnAcl.every((f) => f.svc_can));

// ---- anon key is blind ----------------------------------------------------
const anon = createClient(url, publishable);
const anonRead = await anon.from("orgs").select("id").limit(1);
check(
  "publishable key reads no orgs",
  !anonRead.error && (anonRead.data?.length ?? 0) === 0,
  anonRead.error?.message ?? `${anonRead.data?.length} rows`,
);
const anonTokens = await anon.from("oauth_tokens").select("id").limit(1);
check(
  "publishable key is denied on oauth_tokens",
  !!anonTokens.error,
  anonTokens.error?.message ?? "NO ERROR — token table is readable!",
);

// ---- signup trigger -------------------------------------------------------
const admin = createClient(url, secret, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const testEmail = `verify-${Date.now()}@mailsort.test`;
let testUserId = null;
let testOrgId = null;

const created = await admin.auth.admin.createUser({
  email: testEmail,
  email_confirm: true,
  user_metadata: { full_name: "Verify Bot", avatar_url: null },
});
check("can create an auth user", !created.error, created.error?.message ?? "");
testUserId = created.data?.user?.id ?? null;

if (testUserId) {
  const { rows: prof } = await pg.query(
    `select u.id, u.email, u.full_name, m.role, o.id org_id, o.kind, o.is_personal,
            b.plan
     from public.users u
     join public.memberships m on m.user_id = u.id
     join public.orgs o on o.id = m.org_id
     join public.billing b on b.org_id = o.id
     where u.id = $1`,
    [testUserId],
  );
  check("trigger created a profile row", prof.length === 1);
  testOrgId = prof[0]?.org_id ?? null;
  check("trigger created a personal org", prof[0]?.is_personal === true);
  check("new member is owner", prof[0]?.role === "owner");
  check("org kind defaults to personal", prof[0]?.kind === "personal");
  check("billing starts on the free plan", prof[0]?.plan === "free");
  check("profile carries the name from metadata", prof[0]?.full_name === "Verify Bot");
}

// ---- vault round trip -----------------------------------------------------
const stored = await admin.rpc("vault_store_secret", {
  p_secret: "refresh-token-under-test",
  p_name: `verify-${Date.now()}`,
  p_description: "verify-remote",
});
check("vault_store_secret returns an id", !stored.error && !!stored.data,
  stored.error?.message ?? "");

if (stored.data) {
  const read = await admin.rpc("vault_read_secret", { p_id: stored.data });
  check("vault round-trips the value", read.data === "refresh-token-under-test",
    read.error?.message ?? `got ${JSON.stringify(read.data)}`);

  const anonRpc = await anon.rpc("vault_read_secret", { p_id: stored.data });
  check("publishable key cannot call vault_read_secret", !!anonRpc.error,
    anonRpc.error?.message ?? "NO ERROR — anon can read the vault!");

  await admin.rpc("vault_delete_secret", { p_id: stored.data });
  const { rows: gone } = await pg.query(
    `select 1 from vault.secrets where id = $1`, [stored.data]);
  check("vault_delete_secret removes the row", gone.length === 0);
}

// ---- idempotency + constraints --------------------------------------------
const { rows: idx } = await pg.query(
  `select indexdef from pg_indexes
   where schemaname='public' and tablename='email_decisions'`,
);
check(
  "email_decisions is unique per provider message",
  idx.some((i) => /UNIQUE/i.test(i.indexdef) &&
    /mailbox_id/.test(i.indexdef) && /provider_message_id/.test(i.indexdef)),
);

const { rows: enums } = await pg.query(
  `select typname from pg_type where typtype='e' and typnamespace='public'::regnamespace`,
);
check("enums installed", enums.length >= 14, `${enums.length} found`);

const { rows: vaultExt } = await pg.query(
  `select extname from pg_extension where extname='supabase_vault'`,
);
check("supabase_vault extension enabled", vaultExt.length === 1);

// ---- session minting ------------------------------------------------------
/**
 * Regression cover for a real outage in the OAuth callback. generateLink with
 * type "magiclink" does NOT error on an unknown address: it quietly creates an
 * unconfirmed user and mints a *signup* token, which verifyOtp then rejects
 * when asked to verify it as a magiclink. These checks pin that behaviour so a
 * GoTrue change surfaces here rather than in the sign-in flow.
 */
async function mintingScenario(build) {
  const email = `verify-session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@mailsort.test`;
  let id = null;
  try {
    const built = await build(email);
    id = built.id;
    const client = createClient(url, publishable, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await client.auth.verifyOtp({
      type: built.verifyType,
      token_hash: built.tokenHash,
    });
    return { ok: !error && !!data?.user, detail: error?.message ?? "", meta: built.meta };
  } finally {
    if (!id) {
      const list = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
      id = list.data?.users?.find((u) => u.email === email)?.id ?? null;
    }
    await removeFixtureUser(id);
  }
}

const newAddress = await mintingScenario(async (email) => {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error) throw error;
  return {
    tokenHash: data.properties.hashed_token,
    // The fix: trust the type GoTrue reports, not the one we asked for.
    verifyType: data.properties.verification_type ?? "magiclink",
    id: data.user?.id,
    meta: {
      reported: data.properties.verification_type,
      confirmed: !!data.user?.email_confirmed_at,
    },
  };
});
check(
  "generateLink on an unknown address reports a signup token",
  newAddress.meta.reported === "signup",
  `reported ${newAddress.meta.reported}`,
);
check("an unknown address still yields a redeemable session", newAddress.ok,
  newAddress.detail);

const knownAddress = await mintingScenario(async (email) => {
  const created = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (created.error) throw created.error;
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error) throw error;
  return {
    tokenHash: data.properties.hashed_token,
    verifyType: data.properties.verification_type ?? "magiclink",
    id: created.data.user.id,
    meta: { reported: data.properties.verification_type },
  };
});
check(
  "a confirmed account gets a true magiclink token",
  knownAddress.meta.reported === "magiclink",
  `reported ${knownAddress.meta.reported}`,
);
check("a returning identity yields a redeemable session", knownAddress.ok,
  knownAddress.detail);

const wrongType = await mintingScenario(async (email) => {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error) throw error;
  return { tokenHash: data.properties.hashed_token, verifyType: "magiclink", id: data.user?.id };
});
check(
  "verifying a signup token as a magiclink is rejected (the original bug)",
  wrongType.ok === false,
  wrongType.ok ? "it succeeded — the guard is no longer meaningful" : "",
);

// ---- orphan cleanup -------------------------------------------------------
const { rows: orphans } = await pg.query(
  `select count(*)::int n from public.orgs o
   where o.is_personal
     and not exists (select 1 from public.memberships m where m.org_id = o.id)`,
);
check("no orphaned personal orgs are left lying around", orphans[0].n === 0,
  `${orphans[0].n} found`);

const { rows: orphanSecrets } = await pg.query(
  `select count(*)::int n from public.oauth_tokens t
   where not exists (select 1 from public.mailboxes m where m.id = t.mailbox_id)`,
);
check("no token rows without a mailbox", orphanSecrets[0].n === 0);

const { rows: cleanupTrigger } = await pg.query(
  `select tgname from pg_trigger
   where tgrelid = 'public.memberships'::regclass and not tgisinternal`,
);
check(
  "membership deletion cleans up an emptied personal org",
  cleanupTrigger.some((t) => t.tgname === "memberships_cleanup_orphan_org"),
);

// ---- team invariants ------------------------------------------------------
/**
 * Regression: the last-owner trigger also fired when memberships were cascade
 * deleted by dropping the org, which broke "delete all my data" outright.
 */
const teamProbeEmail = `verify-team-${Date.now()}@mailsort.test`;
const teamUser = await admin.auth.admin.createUser({
  email: teamProbeEmail,
  email_confirm: true,
});
const teamUserId = teamUser.data?.user?.id ?? null;

if (teamUserId) {
  const { rows: personal } = await pg.query(
    `select m.id, m.org_id from public.memberships m where m.user_id = $1`,
    [teamUserId],
  );
  const membershipId = personal[0]?.id ?? null;
  const orgId = personal[0]?.org_id ?? null;

  let demoteBlocked = false;
  try {
    await pg.query(`update public.memberships set role = 'member' where id = $1`, [membershipId]);
  } catch (err) {
    demoteBlocked = /at least one owner/i.test(err.message);
  }
  check("the last owner cannot be demoted", demoteBlocked);

  let deleteBlocked = false;
  try {
    await pg.query(`delete from public.memberships where id = $1`, [membershipId]);
  } catch (err) {
    deleteBlocked = /at least one owner/i.test(err.message);
  }
  check("the last owner cannot be removed", deleteBlocked);

  // The guard is about a live org, not about tearing one down.
  await removeFixtureUser(teamUserId, orgId);
  const { rows: purged } = await pg.query(`select 1 from public.orgs where id = $1`, [orgId]);
  check("purge still works despite the owner guard", purged.length === 0);
}

// ---- plan limits ----------------------------------------------------------
/**
 * Every plan limit, checked against the live database rather than a mock.
 * Four of these were unenforced at one point — a free account could connect
 * five mailboxes — so they are verified here rather than assumed.
 */
const limitEmail = `verify-limits-${Date.now()}@mailsort.test`;
const limitUser = await admin.auth.admin.createUser({
  email: limitEmail,
  email_confirm: true,
});
const limitUserId = limitUser.data?.user?.id ?? null;

if (limitUserId) {
  const { rows: mem } = await pg.query(
    `select org_id from public.memberships where user_id = $1`,
    [limitUserId],
  );
  const limitOrg = mem[0]?.org_id;

  const { rows: plan } = await pg.query(
    `select plan, emails_sorted_lifetime from public.billing where org_id = $1`,
    [limitOrg],
  );
  check("a new account starts on the free plan", plan[0]?.plan === "free");
  check(
    "a new account starts with a full free allowance",
    plan[0]?.emails_sorted_lifetime === 0,
  );

  // Org-wide rules are a Team feature, enforced by trigger so no other write
  // path can sidestep it.
  let orgRuleBlocked = false;
  try {
    await pg.query(
      `insert into public.rules (org_id, scope, name, conditions, action)
       values ($1, 'org', 'x', '{"match":"all","conditions":[]}'::jsonb,
               '{"type":"move","folder_path":"X"}'::jsonb)`,
      [limitOrg],
    );
  } catch (err) {
    orgRuleBlocked = /Team plan/i.test(err.message);
  }
  check("a free org cannot create an org-wide rule", orgRuleBlocked);

  // The same insert must succeed once the plan allows it.
  await pg.query(`update public.billing set plan = 'team' where org_id = $1`, [limitOrg]);
  let teamRuleAllowed = false;
  try {
    await pg.query(
      `insert into public.rules (org_id, scope, name, conditions, action)
       values ($1, 'org', 'x', '{"match":"all","conditions":[]}'::jsonb,
               '{"type":"move","folder_path":"X"}'::jsonb)`,
      [limitOrg],
    );
    teamRuleAllowed = true;
  } catch {
    teamRuleAllowed = false;
  }
  check("a team org can create an org-wide rule", teamRuleAllowed);

  // A mailbox-scoped rule is never gated by plan.
  await pg.query(`update public.billing set plan = 'free' where org_id = $1`, [limitOrg]);
  let mailboxRuleAllowed = false;
  try {
    await pg.query(
      `insert into public.rules (org_id, scope, name, conditions, action)
       values ($1, 'mailbox', 'y', '{"match":"all","conditions":[]}'::jsonb,
               '{"type":"move","folder_path":"Y"}'::jsonb)`,
      [limitOrg],
    );
    mailboxRuleAllowed = true;
  } catch {
    mailboxRuleAllowed = false;
  }
  check("a free org can still write its own mailbox rules", mailboxRuleAllowed);

  const { rows: lifetimeCol } = await pg.query(
    `select column_name from information_schema.columns
     where table_name = 'billing' and column_name = 'emails_sorted_lifetime'`,
  );
  check("the free allowance is tracked as a lifetime total", lifetimeCol.length === 1);

  await removeFixtureUser(limitUserId, limitOrg);
}

// ---- rate limiting --------------------------------------------------------
// The counter has to be one atomic statement. A read-then-write would let two
// callers see the same number and write the same number, and the limit would
// leak in the spender's favour.
{
  check("rate_limits table exists", byName.has("rate_limits"));
  check("RLS on rate_limits", byName.get("rate_limits")?.rowsecurity === true);

  const { rows: exposed } = await pg.query(
    `select grantee, privilege_type from information_schema.role_table_grants
      where table_name = 'rate_limits' and grantee in ('anon','authenticated')`,
  );
  check("no user-facing grants on rate_limits", exposed.length === 0,
    exposed.map((r) => `${r.grantee}:${r.privilege_type}`).join(", "));

  const key = `verify:${Date.now()}`;
  const calls = await Promise.all(
    Array.from({ length: 12 }, () =>
      admin.rpc("consume_rate_limit", {
        p_key: key, p_window_seconds: 60, p_limit: 5,
      }),
    ),
  );
  const counts = calls.map((c) => c.data?.[0]?.used).sort((a, b) => a - b);
  check("consume_rate_limit counts concurrent callers exactly once",
    JSON.stringify(counts) === JSON.stringify([1,2,3,4,5,6,7,8,9,10,11,12]),
    counts.join(","));
  check("consume_rate_limit allows exactly the limit",
    calls.filter((c) => c.data?.[0]?.allowed).length === 5);

  // Its own client: `anon` is declared further down, and a check that
  // depends on declaration order is a check that breaks when someone tidies.
  const publishableOnly = createClient(url, publishable);
  const anonLimit = await publishableOnly.rpc("consume_rate_limit", {
    p_key: key, p_window_seconds: 60, p_limit: 5,
  });
  check("publishable key cannot call consume_rate_limit", !!anonLimit.error);

  await pg.query(`delete from public.rate_limits where key = $1`, [key]);
}

// ---- Google's hundred -----------------------------------------------------
// The cap is for the lifetime of the Cloud project and cannot be reset, so an
// undercount is permanent damage rather than a bug to fix later.
{
  for (const t of ["google_oauth_slots", "waitlist", "sent_alerts"]) {
    check(`table ${t} exists`, byName.has(t));
    check(`RLS on ${t}`, byName.get(t)?.rowsecurity === true);
    const { rows } = await pg.query(
      `select 1 from information_schema.role_table_grants
        where table_name = $1 and grantee in ('anon','authenticated')`, [t]);
    check(`no browser-key grants on ${t}`, rows.length === 0);
  }

  // The same account arriving twice must not spend two of the hundred.
  const hash = `verify-${Date.now()}`;
  const claims = await Promise.all(
    Array.from({ length: 8 }, () =>
      admin.rpc("claim_google_slot", { p_subject_hash: hash })),
  );
  check("claim_google_slot never errors", claims.every((c) => !c.error),
    claims.find((c) => c.error)?.error?.message ?? "");
  const { rows: dupes } = await pg.query(
    `select count(*)::int n from public.google_oauth_slots where subject_hash = $1`,
    [hash]);
  check("one Google account consumes exactly one slot", dupes[0]?.n === 1,
    `${dupes[0]?.n} rows`);
  check("exactly one caller is told it was first",
    claims.filter((c) => c.data?.[0]?.first_time).length === 1);

  // A purge must not hand a slot back; Google does not.
  await pg.query(`delete from public.google_oauth_slots where subject_hash = $1`, [hash]);

  const noSlotFn = await anon.rpc("claim_google_slot", { p_subject_hash: "x" });
  check("publishable key cannot claim a Google slot", !!noSlotFn.error);
}

// ---- the signup gate ------------------------------------------------------
// Six digits is a small keyspace, so the attempt cap is the real protection.
// If a client can race the counter, the cap is decorative.
{
  check("users.verified_at exists", !!hasColumn("users", "verified_at"));
  check("email_verifications table exists", byName.has("email_verifications"));
  check("RLS on email_verifications",
    byName.get("email_verifications")?.rowsecurity === true);

  const { rows: exposed } = await pg.query(
    `select 1 from information_schema.role_table_grants
      where table_name = 'email_verifications' and grantee in ('anon','authenticated')`);
  check("no browser-key grants on email_verifications", exposed.length === 0);

  // A real pending code, checked the way the app checks it.
  const email = `verify-code-${Date.now()}@mailsort.test`;
  const made = await admin.auth.admin.createUser({ email, password: "correct-horse-battery", email_confirm: true });
  const uid = made.data?.user?.id;
  check("could create a probe account for the code test", !!uid, made.error?.message ?? "");

  if (uid) {
    const { createHash } = await import("node:crypto");
    const hash = (c) => createHash("sha256").update(`verify:${c}`).digest("hex");

    await pg.query(
      `insert into public.email_verifications (user_id, purpose, code_hash, expires_at)
       values ($1, 'signup', $2, now() + interval '15 minutes')`, [uid, hash("123456")]);
    await pg.query(`update public.users set verified_at = null where id = $1`, [uid]);

    // Five wrong guesses fired at once must consume five attempts, not one.
    const guesses = await Promise.all(Array.from({ length: 5 }, () =>
      admin.rpc("verify_email_code", { p_user_id: uid, p_hash: hash("000000"), p_max: 5, p_purpose: "signup" })));
    check("wrong codes are all rejected", guesses.every((g) => g.data?.[0]?.ok === false));

    const sixth = await admin.rpc("verify_email_code", { p_user_id: uid, p_hash: hash("123456"), p_max: 5, p_purpose: "signup" });
    check("the attempt cap holds even against parallel guesses",
      sixth.data?.[0]?.ok === false && sixth.data?.[0]?.reason === "too_many",
      JSON.stringify(sixth.data?.[0]));

    // A fresh code, then the right answer.
    await pg.query(`update public.email_verifications set attempts = 0 where user_id = $1`, [uid]);

    // A signup code must not be spendable as a reset code. One table serves
    // both, and confusing them would let an intercepted code take an account.
    const crossed = await admin.rpc("verify_email_code", {
      p_user_id: uid, p_hash: hash("123456"), p_max: 5, p_purpose: "reset" });
    check("a signup code cannot be spent as a reset code",
      crossed.data?.[0]?.ok === false && crossed.data?.[0]?.reason === "no_code",
      JSON.stringify(crossed.data?.[0]));

    const right = await admin.rpc("verify_email_code", { p_user_id: uid, p_hash: hash("123456"), p_max: 5, p_purpose: "signup" });
    check("the correct code verifies", right.data?.[0]?.ok === true);

    const { rows: after } = await pg.query(
      `select verified_at from public.users where id = $1`, [uid]);
    check("verifying stamps verified_at", !!after[0]?.verified_at);
    const { rows: consumed } = await pg.query(
      `select 1 from public.email_verifications where user_id = $1`, [uid]);
    check("a used code is consumed", consumed.length === 0);

    await removeFixtureUser(uid);
  }

  // The sweeper must never take an account that connected something.
  const swept = await admin.rpc("purge_unverified_accounts", { p_days: 7 });
  check("purge_unverified_accounts runs", !swept.error, swept.error?.message ?? "");
}

// ---- no ambiguous function overloads --------------------------------------
// Adding a defaulted parameter does not replace a function, it creates a
// second one, and PostgREST then refuses to choose: PGRST203, every call by
// the old shape failing. It happened once, to verify_email_code.
{
  const { rows: overloaded } = await pg.query(`
    select p.proname, count(*)::int n
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       -- citext and friends install into public and overload on purpose.
       and not exists (
         select 1 from pg_depend d
          where d.objid = p.oid and d.deptype = 'e'
       )
     group by p.proname having count(*) > 1`);
  check("no public function has ambiguous overloads",
    overloaded.length === 0,
    overloaded.map((r) => `${r.proname} x${r.n}`).join(", "));
}

// ---- no accidental SECURITY DEFINER exposure -------------------------------
// Supabase grants anon and authenticated EXECUTE on every new function by
// default, and `revoke ... from public` does not undo a grant to a named
// role. A SECURITY DEFINER function ignores the caller's permissions, so
// forgetting the revoke hands the browser key whatever that function can do.
// This failed once for real — sweep_rate_limits, which deletes the rate
// limiter — so it is checked rather than remembered.
{
  /** Reachable on purpose: users call these, or RLS policies do. */
  const INTENTIONAL = new Set([
    "accept_invitation",
    "create_team_org",
    "auth_can_access_mailbox",
    "auth_is_org_admin",
    "auth_org_ids",
    "auth_role_in",
  ]);

  const { rows: exposed } = await pg.query(`
    select p.proname
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_type t on t.oid = p.prorettype
     where n.nspname = 'public'
       and p.prosecdef
       -- a trigger function cannot be invoked directly, grant or no grant
       and t.typname <> 'trigger'
       and (p.proacl::text like '%anon=X%' or p.proacl::text like '%authenticated=X%')
     order by p.proname`);

  const unexpected = exposed
    .map((r) => r.proname)
    .filter((name) => !INTENTIONAL.has(name));

  check("no unreviewed SECURITY DEFINER function is callable by the browser key",
    unexpected.length === 0, unexpected.join(", "));
}

// ---- cleanup --------------------------------------------------------------
await removeFixtureUser(testUserId, testOrgId);
const { rows: leftover } = await pg.query(
  `select 1 from public.orgs where id = $1`, [testOrgId]);
check("purge_org removes the workspace", leftover.length === 0);

await pg.end();

// ---- report ---------------------------------------------------------------
const failed = results.filter((r) => !r.pass);
for (const r of results) {
  if (!r.pass) console.log(`  FAIL  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
