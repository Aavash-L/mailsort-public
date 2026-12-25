import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { isVerified } from "@/lib/signup/gate";
import { imapPreset } from "@/lib/imap/presets";
import { isImapConfigured } from "@/lib/imap/service";
import { ImapConnect } from "@/components/mailbox/imap-connect";

export const metadata = { title: "Connect Yahoo Mail" };

export default async function ConnectImapPage({
  params,
  searchParams,
}: {
  params: Promise<{ preset: string }>;
  searchParams: Promise<{ orgId?: string }>;
}) {
  const [{ preset: presetId }, { orgId }] = await Promise.all([params, searchParams]);
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const preset = imapPreset(presetId);
  if (!preset || !preset.enabled || !isImapConfigured()) notFound();

  // Same gate as the OAuth connect flow: a mailbox needs a proven address.
  if (!(await isVerified(user.id))) redirect("/verify?next=/app");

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
      mode={{ kind: "connect", orgId }}
    />
  );
}
