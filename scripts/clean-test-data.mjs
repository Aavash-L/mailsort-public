#!/usr/bin/env node
/**
 * Removes the accounts the live tests create.
 *
 * Every fixture user is minted at `<something>@mailsort.test`, a domain that
 * cannot receive mail and that no real person can sign up with. The suites
 * mostly tidy up after themselves, but a run that fails half-way leaves its
 * user behind, and those accumulate in the same auth table the real users
 * live in.
 *
 * Deletion goes through the admin API rather than SQL so Supabase's own
 * cascade runs, and the orphaned-org trigger clears the personal workspace
 * that signup created. Pass --dry to see what would go without doing it.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
  const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
}

const FIXTURE_DOMAIN = "@mailsort.test";
const dry = process.argv.includes("--dry");

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const doomed = [];
for (let page = 1; ; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  if (error) throw new Error(error.message);
  if (!data.users.length) break;
  doomed.push(...data.users.filter((u) => u.email?.endsWith(FIXTURE_DOMAIN)));
  if (data.users.length < 200) break;
}

// A real address must never reach the delete call, whatever the listing said.
const unsafe = doomed.filter((u) => !u.email?.endsWith(FIXTURE_DOMAIN));
if (unsafe.length) throw new Error("refusing to delete a non-fixture account");

console.log(`${doomed.length} fixture account${doomed.length === 1 ? "" : "s"} to remove`);
if (dry) {
  for (const user of doomed) console.log(`  would delete ${user.email}`);
  process.exit(0);
}

let removed = 0;
let failed = 0;
for (const user of doomed) {
  // Purge the workspaces first. Deleting the user cascades its membership
  // away, and the last-owner guard refuses that — purge_org is the path that
  // sets the transaction-local flag allowing it.
  const { data: memberships } = await admin
    .from("memberships")
    .select("org_id")
    .eq("user_id", user.id);

  for (const membership of memberships ?? []) {
    await admin.rpc("purge_org", { p_org_id: membership.org_id });
  }

  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) {
    failed++;
    console.error(`  ${user.email}: ${error.message}`);
  } else {
    removed++;
  }
}

console.log(`removed ${removed}${failed ? `, ${failed} failed` : ""}`);
process.exit(failed ? 1 : 0);
