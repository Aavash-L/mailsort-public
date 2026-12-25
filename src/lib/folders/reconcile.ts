import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { comparablePath } from "@/lib/providers/path";
import type { MailAdapter, ProviderFolder } from "@/lib/providers/types";
import type { Folder, Mailbox, RuleAction } from "@/lib/db/types";

/**
 * Makes our record of a mailbox's folders match the mailbox.
 *
 * Until now the folders table held only what the approved plan created, so a
 * folder somebody already had — or made later in Outlook — was invisible to
 * the classifier: it could not file into a folder it had never been told
 * about. This reads the real tree and mirrors it.
 *
 * Strictly read-only against the mail account. Nothing here renames, moves,
 * merges or deletes a folder; the only writes are to our own table. A folder
 * that has vanished from the mailbox is marked inactive rather than deleted,
 * so the decisions that filed mail into it still make sense.
 */

export interface ReconcileResult {
  /** Folders the person had, or made later, that we had never recorded. */
  added: string[];
  /** Ones whose path changed in the mail client — usually a rename there. */
  repathed: Array<{ from: string; to: string }>;
  /** Gone from the mailbox; kept as history, no longer offered. */
  deactivated: string[];
  /** Rules that aimed at a deleted folder and have been switched off. */
  disabledRules: Array<{ id: string; name: string; path: string }>;
  /** Total user folders the mailbox now has, system folders excluded. */
  total: number;
}

export async function reconcileFolders(
  mailbox: Mailbox,
  adapter: MailAdapter = adapterForMailbox(mailbox),
): Promise<ReconcileResult> {
  const db = createAdminSupabase();
  const remote = await adapter.listFolders();

  const { data: mirrored } = await db
    .from("folders")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .returns<Folder[]>();

  const rows = mirrored ?? [];
  const byProviderId = new Map(
    rows.filter((row) => row.provider_folder_id).map((row) => [row.provider_folder_id!, row]),
  );
  const byPath = new Map(rows.map((row) => [comparablePath(row.path), row]));

  const result: ReconcileResult = {
    added: [], repathed: [], deactivated: [], disabledRules: [], total: 0,
  };
  const seen = new Set<string>();

  for (const folder of remote) {
    // The inbox, Sent, Trash and friends are not destinations we file into.
    if (folder.kind === "system") continue;
    result.total++;

    // Match on the provider's own id first: that is what survives a rename.
    const existing = byProviderId.get(folder.id) ?? byPath.get(comparablePath(folder.path));

    if (!existing) {
      await db.from("folders").upsert(
        {
          org_id: mailbox.org_id,
          mailbox_id: mailbox.id,
          provider_folder_id: folder.id,
          name: folder.name,
          path: folder.path,
          // Theirs, not ours: recorded so we can file into it, never touched.
          kind: "user",
          origin: "provider",
          is_active: true,
          message_count: folder.messageCount ?? 0,
        },
        { onConflict: "mailbox_id,path" },
      );
      result.added.push(folder.path);
      seen.add(comparablePath(folder.path));
      continue;
    }

    seen.add(comparablePath(existing.path));
    seen.add(comparablePath(folder.path));


    // Read before the update below: afterwards this row describes the new
    // state, and the rename would be reported as from-itself-to-itself.
    const previousPath = existing.path;
    const movedInMailClient = comparablePath(previousPath) !== comparablePath(folder.path);
    const changed =
      movedInMailClient ||
      existing.provider_folder_id !== folder.id ||
      existing.name !== folder.name ||
      !existing.is_active ||
      existing.message_count !== (folder.messageCount ?? existing.message_count);

    if (!changed) continue;

    await db
      .from("folders")
      .update({
        provider_folder_id: folder.id,
        name: folder.name,
        path: folder.path,
        is_active: true,
        message_count: folder.messageCount ?? existing.message_count,
      })
      .eq("id", existing.id);

    if (movedInMailClient) {
      result.repathed.push({ from: previousPath, to: folder.path });
      // Rules aim at a path. Follow the rename rather than quietly stop firing.
      await repointRules(mailbox, previousPath, folder.path);
    }
  }

  for (const row of rows) {
    if (row.kind === "system") continue;
    if (seen.has(comparablePath(row.path))) continue;
    if (!row.is_active) continue;
    // Deleted in the mail client. Keep the row — decisions reference it — but
    // stop offering it as somewhere to file.
    await db.from("folders").update({ is_active: false }).eq("id", row.id);
    result.deactivated.push(row.path);
  }

  /**
   * A rule still aiming at a folder that is gone keeps firing and keeps
   * failing, because the folder's recorded id is dead — that is exactly what
   * "labelId not found" in the activity feed was. A rename follows the
   * folder; a deletion cannot, so the honest answer is to stop the rule
   * rather than to quietly recreate a folder somebody removed on purpose.
   *
   * Every inactive folder is checked, not only the ones retired just now.
   * A folder deactivated by an earlier run has rules pointing at it too, and
   * if this only looked at today's deletions those would fail forever. One
   * query for the whole set, so a mailbox with a long history of deleted
   * folders still costs a single round trip.
   */
  const goneForGood = rows
    .filter((row) => row.kind !== "system")
    .filter((row) => !seen.has(comparablePath(row.path)))
    .map((row) => row.path);

  if (goneForGood.length > 0) {
    result.disabledRules.push(...(await disableRulesFor(mailbox, goneForGood)));
  }

  return result;
}

async function repointRules(mailbox: Mailbox, from: string, to: string): Promise<void> {
  const db = createAdminSupabase();
  const { data: rules } = await db
    .from("rules")
    .select("id,action")
    .eq("org_id", mailbox.org_id)
    .or(`mailbox_id.eq.${mailbox.id},mailbox_id.is.null`)
    .returns<Array<{ id: string; action: RuleAction }>>();

  for (const rule of rules ?? []) {
    if (!rule.action?.folder_path) continue;
    if (comparablePath(rule.action.folder_path) !== comparablePath(from)) continue;
    await db
      .from("rules")
      .update({ action: { ...rule.action, folder_path: to } })
      .eq("id", rule.id);
  }
}

async function disableRulesFor(
  mailbox: Mailbox,
  paths: string[],
): Promise<Array<{ id: string; name: string; path: string }>> {
  const db = createAdminSupabase();
  const missing = new Set(paths.map(comparablePath));

  const { data: rules } = await db
    .from("rules")
    .select("id,name,action,enabled")
    .eq("org_id", mailbox.org_id)
    .eq("enabled", true)
    .or(`mailbox_id.eq.${mailbox.id},mailbox_id.is.null`)
    .returns<Array<{ id: string; name: string; action: RuleAction; enabled: boolean }>>();

  const stopped: Array<{ id: string; name: string; path: string }> = [];
  for (const rule of rules ?? []) {
    const target = rule.action?.folder_path;
    if (!target) continue;
    if (!missing.has(comparablePath(target))) continue;
    await db.from("rules").update({ enabled: false }).eq("id", rule.id);
    stopped.push({ id: rule.id, name: rule.name, path: target });
  }
  return stopped;
}

/** The mailbox's own folders, for deciding whether setup has anything to adopt. */
export function meaningfulFolders(folders: ProviderFolder[]): ProviderFolder[] {
  return folders.filter((folder) => folder.kind !== "system");
}
