import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { imapPresetForMailbox } from "@/lib/imap/presets";
import { ImapConnect } from "@/components/mailbox/imap-connect";
import type { Mailbox } from "@/lib/db/types";

export const metadata = { title: "Update app password" };

export default async function AppPasswordPage({
  params,
}: {
  params: Promise<{ mailboxId: string }>;
}) {
  const { mailboxId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  // Asked as the user: RLS answers "not yours" the same as "not there".
  const supabase = await createServerSupabase();
  const { data: mailbox } = await supabase
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) notFound();

  const preset = imapPresetForMailbox(mailbox);
  if (!preset) notFound();

  return (
    <ImapConnect
      preset={{
        id: preset.id,
        name: preset.name,
        label: preset.label,
        appPasswordUrl: preset.appPasswordUrl,
        docsUrl: preset.docsUrl,
        appPasswordFormat: preset.appPasswordFormat,
        steps: preset.steps,
      }}
      mode={{
        kind: "update",
        mailboxId: mailbox.id,
        email: mailbox.email_address,
        lastError: mailbox.status === "needs_reauth" ? mailbox.last_error : null,
      }}
    />
  );
}
