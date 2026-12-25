import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadSession } from "@/lib/onboarding/session";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { isSetupUnfinished } from "@/lib/onboarding/state";
import type { Mailbox } from "@/lib/db/types";

export const metadata = { title: "Set up sorting" };

export default async function OnboardingPage({
  params,
}: {
  params: Promise<{ mailboxId: string }>;
}) {
  const { mailboxId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  // Ask as the user so RLS decides whether this mailbox is theirs to see.
  const supabase = await createServerSupabase();
  const { data: visible } = await supabase
    .from("mailboxes")
    .select("id,onboarding_state")
    .eq("id", mailboxId)
    .maybeSingle<Pick<Mailbox, "id" | "onboarding_state">>();

  if (!visible) notFound();
  // Approved already (confirmed, backfilling or ready): nothing left to set up.
  if (!isSetupUnfinished(visible.onboarding_state)) {
    redirect(`/app/mailbox/${mailboxId}`);
  }

  const session = await loadSession(mailboxId);
  if (!session) notFound();

  return <OnboardingFlow initial={session} />;
}
