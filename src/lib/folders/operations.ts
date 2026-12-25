import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailbox } from "@/lib/providers";
import { recordAudit } from "@/lib/audit";
import { comparablePath, normalizePath, splitPath } from "@/lib/providers/path";
import { ProviderError } from "@/lib/providers/errors";
import type { MailAdapter } from "@/lib/providers/types";
import type { Folder, Mailbox, RuleAction } from "@/lib/db/types";

/**
 * Renaming and removing folders.
 *
 * Removing is the delicate one. Deleting a Gmail label only unlabels its
 * messages, but deleting an Outlook folder sweeps its contents into Deleted
 * Items. Rather than let one instruction mean two different things, a folder
 * is always emptied first: every message in it moves somewhere the user chose,
 * and only then is the empty folder removed. "We never delete a message" then
 * holds on both providers, not only the forgiving one.
 */

/** A cap, so one sentence cannot silently rewrite a huge folder. */
export const MAX_MESSAGES_PER_EMPTY = 2000;

export interface FolderOperationResult {
  ok: boolean;
  message: string;
  movedMessages?: number;
}

export async function renameFolder(params: {
  mailbox: Mailbox;
  folderId: string;
  newPath: string;
  actorUserId: string;
}): Promise<FolderOperationResult> {
  const db = createAdminSupabase();
  const { data: folder } = await db
    .from("folders")
    .select("*")
    .eq("id", params.folderId)
    .eq("mailbox_id", params.mailbox.id)
    .maybeSingle<Folder>();

  if (!folder) return { ok: false, message: "That folder no longer exists" };
  if (folder.kind === "system") {
    return {
      ok: false,
      message: `${folder.path} is your mail provider's own folder and can't be renamed`,
    };
  }
  if (folder.kind === "review") {
    return {
      ok: false,
      message:
        "Sorting depends on knowing where uncertain mail goes, so the review folder isn't renamed from here",
    };
  }

  const target = normalizePath(params.newPath);
  if (!target) return { ok: false, message: "That isn't a usable folder name" };

  const { data: existing } = await db
    .from("folders")
    .select("id,path,is_active")
    .eq("mailbox_id", params.mailbox.id)
    .returns<Array<{ id: string; path: string; is_active: boolean }>>();

  // Only folders that still exist can clash. One deleted in the mail client
  // keeps its row for the decisions that reference it, and refusing to reuse
  // the name would mean somebody who deleted a folder could never make it
  // again — "you already have a folder called statement", about one they can
  // see is gone.
  const clash = (existing ?? []).find(
    (f) =>
      f.id !== folder.id &&
      f.is_active &&
      comparablePath(f.path) === comparablePath(target),
  );
  if (clash) {
    return { ok: false, message: `You already have a folder called ${clash.path}` };
  }

  const adapter = adapterForMailbox(params.mailbox);
  const renamed = await adapter.renameFolder(folder.provider_folder_id!, target);

  // Children carry the old path as a prefix and have to follow it.
  const oldPrefix = `${folder.path}/`;
  for (const child of existing ?? []) {
    if (!child.path.startsWith(oldPrefix)) continue;
    const childTarget = `${target}/${child.path.slice(oldPrefix.length)}`;
    const { data: childRow } = await db
      .from("folders")
      .select("provider_folder_id")
      .eq("id", child.id)
      .maybeSingle<{ provider_folder_id: string | null }>();

    // Keep whatever id the provider now uses. Gmail and Outlook keep a
    // child's id through its parent's rename; IMAP names a folder by its
    // path, so the child's id changes with it.
    const renamedChild = childRow?.provider_folder_id
      ? await adapter.renameFolder(childRow.provider_folder_id, childTarget)
      : null;
    await db
      .from("folders")
      .update({
        path: childTarget,
        name: splitPath(childTarget).pop()!,
        ...(renamedChild ? { provider_folder_id: renamedChild.id } : {}),
      })
      .eq("id", child.id);
  }

  await db
    .from("folders")
    .update({
      path: renamed.path,
      name: renamed.name,
      provider_folder_id: renamed.id,
    })
    .eq("id", folder.id);

  await repointRules(params.mailbox.id, folder.path, renamed.path);

  await recordAudit({
    orgId: params.mailbox.org_id,
    actorUserId: params.actorUserId,
    action: "folder.renamed",
    targetType: "folder",
    targetId: folder.id,
    metadata: { from: folder.path, to: renamed.path },
  });

  return { ok: true, message: `Renamed ${folder.path} to ${renamed.path}` };
}

export async function removeFolder(params: {
  mailbox: Mailbox;
  folderId: string;
  /** Where its mail goes. Omitted means back to the inbox. */
  moveMessagesTo?: string | null;
  actorUserId: string;
}): Promise<FolderOperationResult> {
  const db = createAdminSupabase();
  const { data: folder } = await db
    .from("folders")
    .select("*")
    .eq("id", params.folderId)
    .eq("mailbox_id", params.mailbox.id)
    .maybeSingle<Folder>();

  if (!folder) return { ok: false, message: "That folder no longer exists" };
  if (folder.kind === "system") {
    return {
      ok: false,
      message: `${folder.path} is your mail provider's own folder and can't be removed`,
    };
  }
  if (folder.kind === "review") {
    return {
      ok: false,
      message: "Sorting needs somewhere to put uncertain mail, so the review folder stays",
    };
  }

  const { data: children } = await db
    .from("folders")
    .select("path")
    .eq("mailbox_id", params.mailbox.id)
    .like("path", `${folder.path}/%`)
    .returns<Array<{ path: string }>>();

  if (children?.length) {
    return {
      ok: false,
      message: `${folder.path} still has folders inside it (${children
        .map((c) => c.path)
        .join(", ")}). Move or remove those first.`,
    };
  }

  const adapter = adapterForMailbox(params.mailbox);
  const destination = params.moveMessagesTo ?? null;
  const { moved, drained } = await emptyFolder({
    adapter,
    mailbox: params.mailbox,
    folder,
    destinationPath: destination,
  });

  // Stopping half-way is not a failure of the mail — every message we touched
  // is safely in its new home — but the folder stays until it is truly empty.
  if (!drained) {
    return {
      ok: false,
      movedMessages: moved,
      message:
        `${folder.path} holds more than ${MAX_MESSAGES_PER_EMPTY} messages, so ` +
        `it was left in place. ${moved} moved to ${destination ?? "your inbox"}; ` +
        `ask again to carry on.`,
    };
  }

  await adapter.deleteFolder(folder.provider_folder_id!);
  await db.from("folders").delete().eq("id", folder.id);

  // A rule aiming at a folder that is gone would never fire again.
  await db
    .from("rules")
    .delete()
    .eq("mailbox_id", params.mailbox.id)
    .filter("action->>folder_path", "eq", folder.path);

  await recordAudit({
    orgId: params.mailbox.org_id,
    actorUserId: params.actorUserId,
    action: "folder.removed",
    targetType: "folder",
    targetId: folder.id,
    metadata: {
      path: folder.path,
      messages_moved: moved,
      moved_to: params.moveMessagesTo ?? "inbox",
    },
  });

  return {
    ok: true,
    movedMessages: moved,
    message:
      moved > 0
        ? `Removed ${folder.path}. ${moved} message${moved === 1 ? "" : "s"} moved to ${
            destination ?? "your inbox"
          }.`
        : `Removed ${folder.path}. It was already empty.`,
  };
}

async function repointRules(mailboxId: string, from: string, to: string) {
  const db = createAdminSupabase();
  const { data: rules } = await db
    .from("rules")
    .select("id,action")
    .eq("mailbox_id", mailboxId)
    .returns<Array<{ id: string; action: RuleAction }>>();

  for (const rule of rules ?? []) {
    if (!rule.action.folder_path) continue;
    if (comparablePath(rule.action.folder_path) !== comparablePath(from)) continue;
    await db
      .from("rules")
      .update({ action: { ...rule.action, folder_path: to } })
      .eq("id", rule.id);
  }
}

/**
 * Moves everything out before the folder goes. No message is deleted; the
 * worst case is mail returning to the inbox it came from.
 */
async function emptyFolder(params: {
  adapter: MailAdapter;
  mailbox: Mailbox;
  folder: Folder;
  destinationPath: string | null;
}): Promise<{ moved: number; drained: boolean }> {
  const { adapter, folder } = params;
  if (!folder.provider_folder_id) return { moved: 0, drained: true };

  const destinationId = params.destinationPath
    ? (await adapter.createFolder(params.destinationPath)).id
    : params.mailbox.provider === "gmail"
      ? "INBOX"
      : await inboxId(adapter);

  let moved = 0;

  for (;;) {
    const page = await adapter.listMessages({
      folderId: folder.provider_folder_id,
      pageSize: 50,
    });
    if (page.messages.length === 0) return { moved, drained: true };

    // Refuse a folder that is plainly too big before touching anything, so the
    // common case is a clean no rather than a half-finished move.
    if (
      moved === 0 &&
      page.estimatedTotal != null &&
      page.estimatedTotal > MAX_MESSAGES_PER_EMPTY
    ) {
      return { moved: 0, drained: false };
    }

    for (const message of page.messages) {
      if (moved >= MAX_MESSAGES_PER_EMPTY) return { moved, drained: false };
      await adapter.moveOrLabel({
        messageId: message.id,
        destinationFolderId: destinationId,
        // Sending mail back to the inbox means leaving it there.
        removeFromInbox: params.destinationPath !== null,
        removeFolderIds: [folder.provider_folder_id],
      });
      moved++;
    }
    // Re-listing rather than paging: the messages just moved are no longer in
    // this folder, and Outlook re-ids them, so a page cursor goes stale.
  }
}

async function inboxId(adapter: MailAdapter): Promise<string> {
  const folders = await adapter.listFolders();
  const inbox = folders.find((f) => comparablePath(f.path) === "inbox");
  if (!inbox) throw new ProviderError("not_found", "Could not find the inbox");
  return inbox.id;
}
