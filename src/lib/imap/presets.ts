import { z } from "zod";
import raw from "./presets.json";

/**
 * IMAP providers that connect with an app password rather than OAuth.
 *
 * The list lives in presets.json so that AOL, iCloud or Fastmail is a config
 * entry, not new code. Shared with services/imap-poller, which is why this
 * file imports nothing from the Next app.
 */

const presetSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  label: z.string().min(1),
  enabled: z.boolean(),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  // Implicit TLS only. STARTTLS on 143 is one downgrade away from sending a
  // full mailbox password in clear, and no preset needs it.
  secure: z.literal(true),
  emailDomains: z.array(z.string()),
  appPasswordUrl: z.string().url(),
  securityPageUrl: z.string().url(),
  docsUrl: z.string().url(),
  appPasswordFormat: z.string(),
  steps: z.array(z.string()),
});

export type ImapPreset = z.infer<typeof presetSchema>;

const PRESETS: ImapPreset[] = z
  .object({ presets: z.array(presetSchema) })
  .parse(raw).presets;

export function allImapPresets(): ImapPreset[] {
  return PRESETS;
}

/** What the connect page offers. A disabled preset has not been tested yet. */
export function enabledImapPresets(): ImapPreset[] {
  return PRESETS.filter((preset) => preset.enabled);
}

export function imapPreset(id: string): ImapPreset | null {
  return PRESETS.find((preset) => preset.id === id) ?? null;
}

/**
 * IMAP mailboxes record their preset as the prefix of provider_account_id
 * ("yahoo:me@yahoo.com"), which keeps the mailboxes table provider-neutral.
 */
export function imapAccountId(presetId: string, email: string): string {
  return `${presetId}:${email.toLowerCase()}`;
}

export function imapPresetForMailbox(mailbox: {
  provider: string;
  provider_account_id: string;
}): ImapPreset | null {
  if (mailbox.provider !== "imap") return null;
  return imapPreset(mailbox.provider_account_id.split(":")[0] ?? "");
}
