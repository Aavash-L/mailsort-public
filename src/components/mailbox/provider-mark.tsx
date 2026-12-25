import { Mail } from "lucide-react";
import { GoogleLogo, MicrosoftLogo } from "@/components/auth/provider-logos";
import { imapPresetForMailbox } from "@/lib/imap/presets";
import type { Mailbox } from "@/lib/db/types";

/**
 * Which service a mailbox is, in words and as a mark. IMAP mailboxes take
 * their name from the preset ("Yahoo"); their mark is a plain envelope
 * rather than another company's logo.
 */

type MailboxLike = Pick<Mailbox, "provider" | "provider_account_id">;

export function providerName(mailbox: MailboxLike): string {
  if (mailbox.provider === "gmail") return "Gmail";
  if (mailbox.provider === "outlook") return "Outlook";
  return imapPresetForMailbox(mailbox)?.name ?? "IMAP";
}

export function ProviderMark({ mailbox, size = "md" }: { mailbox: MailboxLike; size?: "sm" | "md" }) {
  if (mailbox.provider === "gmail") return <GoogleLogo className={size === "sm" ? "size-4" : "size-[1.125rem]"} />;
  if (mailbox.provider === "outlook") return <MicrosoftLogo className={size === "sm" ? "size-3.5" : "size-4"} />;
  return <Mail className={size === "sm" ? "text-muted-foreground size-4" : "text-muted-foreground size-[1.125rem]"} />;
}
