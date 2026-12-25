import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { getAccessToken } from "./access-token";
import { GmailAdapter } from "./gmail";
import { OutlookAdapter } from "./outlook";
import { RemoteImapAdapter } from "./imap-remote";
import { ProviderError } from "./errors";
import type { MailAdapter } from "./types";
import type { Mailbox } from "@/lib/db/types";

export * from "./types";
export { ProviderError } from "./errors";
export type { ProviderErrorCode } from "./errors";
export { GmailAdapter } from "./gmail";
export { OutlookAdapter } from "./outlook";
export { RemoteImapAdapter } from "./imap-remote";
export * from "./path";

/**
 * The one place core logic learns which provider it is talking to. Everything
 * downstream takes a MailAdapter and stays provider-agnostic, which is what
 * makes an IMAP adapter a drop-in later.
 */
export function adapterForMailbox(mailbox: Mailbox): MailAdapter {
  const deps = {
    mailboxId: mailbox.id,
    getAccessToken: () =>
      getAccessToken({ mailboxId: mailbox.id, provider: mailbox.provider }),
  };

  switch (mailbox.provider) {
    case "gmail":
      return new GmailAdapter(deps);
    case "outlook":
      return new OutlookAdapter({
        ...deps,
        // A shared mailbox is addressed by its own UPN, not the connector's.
        userPrincipalName:
          mailbox.kind === "shared" ? mailbox.email_address : undefined,
      });
    case "imap":
      // Yahoo and other app-password mailboxes. The connection lives in
      // services/imap-poller; this adapter forwards to it.
      return new RemoteImapAdapter(mailbox.id);
    default:
      throw new ProviderError(
        "invalid_request",
        `No adapter for provider ${mailbox.provider}`,
      );
  }
}

export async function adapterForMailboxId(
  mailboxId: string,
): Promise<{ adapter: MailAdapter; mailbox: Mailbox }> {
  const db = createAdminSupabase();
  const { data: mailbox, error } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();

  if (error) {
    throw new ProviderError("unknown", `Could not load mailbox: ${error.message}`);
  }
  if (!mailbox) {
    throw new ProviderError("not_found", `Mailbox ${mailboxId} does not exist`);
  }
  if (mailbox.status === "needs_reauth") {
    throw new ProviderError(
      "auth_expired",
      "This mailbox needs to be reconnected before it can be used.",
    );
  }

  return { adapter: adapterForMailbox(mailbox), mailbox };
}
