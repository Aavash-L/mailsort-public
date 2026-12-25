import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { BRAND } from "@/lib/brand";
import { imapPresetForMailbox } from "@/lib/imap/presets";
import type { Mailbox } from "@/lib/db/types";

/**
 * Telling someone their mailbox has stopped sorting.
 *
 * A badge in the app is no use here: the whole point of this product is that
 * you stop visiting it. Sorting silently stopping for a week reads as the
 * product being broken, and the person only finds out when their inbox is a
 * mess again.
 *
 * Once per disconnection, not once per failed refresh — a broken token fails
 * on every sweep, and a mailbox that cannot refresh must not become a mailbox
 * that emails hourly.
 */
export async function notifyNeedsReauth(mailboxId: string): Promise<void> {
  const db = createAdminSupabase();

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) return;

  const { data: owner } = await db
    .from("users")
    .select("email,full_name")
    .eq("id", mailbox.user_id ?? "")
    .maybeSingle<{ email: string; full_name: string | null }>();
  if (!owner?.email) return;

  // Keyed on the mailbox and this disconnection, so reconnecting and later
  // breaking again does send a second note.
  const { data: firstTime } = await db.rpc("claim_alert", {
    p_key: `reauth:${mailboxId}:${mailbox.connected_at ?? "never"}`,
  });
  if (!firstTime) return;

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";

  if (mailbox.provider === "imap") {
    const provider = imapPresetForMailbox(mailbox)?.name ?? "Your mail provider";
    await sendEmail({
      to: owner.email,
      subject: `${BRAND.name} has stopped sorting ${mailbox.email_address}`,
      text: [
        owner.full_name ? `Hi ${owner.full_name.split(" ")[0]},` : "Hi,",
        "",
        `${provider} stopped accepting the app password ${BRAND.name} uses for`,
        `${mailbox.email_address}, so your mail can't be filed right now. Nothing`,
        "has been lost and nothing has moved. Sorting is simply paused.",
        "",
        `Add a new app password: ${appUrl}/app/mailbox/${mailbox.id}/app-password`,
        "",
        "This usually happens when the app password is deleted from your",
        `${provider} account security page, or after you change your ${provider}`,
        "password. Making a new one takes about a minute; then switch sorting",
        "back on and it catches up on what arrived while it was paused.",
        "",
        `— ${BRAND.name}`,
      ].join("\n"),
    });
    return;
  }

  const provider = mailbox.provider === "gmail" ? "Google" : "Microsoft";

  await sendEmail({
    to: owner.email,
    subject: `${BRAND.name} has stopped sorting ${mailbox.email_address}`,
    text: [
      owner.full_name ? `Hi ${owner.full_name.split(" ")[0]},` : "Hi,",
      "",
      `${provider} has withdrawn permission for ${mailbox.email_address}, so`,
      `${BRAND.name} can no longer file your mail. Nothing has been lost and`,
      "nothing has moved — sorting is simply paused until you reconnect.",
      "",
      `Reconnect: ${appUrl}/app/mailbox/${mailbox.id}`,
      "",
      "This usually happens after a password change, or if access was removed",
      `from your ${provider} account settings. Reconnecting takes a few seconds`,
      "and picks up everything that arrived while it was paused.",
      "",
      `— ${BRAND.name}`,
    ].join("\n"),
  });
}
