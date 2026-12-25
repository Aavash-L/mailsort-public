import { redirect } from "next/navigation";
import { getOrgContext, getSessionUser, listOrgs } from "@/lib/auth/session";
import { billingFor } from "@/lib/billing/stripe";
import { planFor } from "@/lib/billing/plans";
import { AppShell } from "@/components/app-shell/app-shell";
import { AssistantProvider } from "@/components/assistant/assistant";
import { createServerSupabase } from "@/lib/supabase/server";
import { isSetupUnfinished } from "@/lib/onboarding/state";
import type { Mailbox } from "@/lib/db/types";

// Private pages. A search engine that follows a stray link gets a redirect
// anyway, but this says so outright.
export const metadata = { robots: { index: false, follow: false } };

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const supabase = await createServerSupabase();
  const [context, orgs, { data: mailboxes }] = await Promise.all([
    getOrgContext(),
    listOrgs(),
    // Asked as the user, so RLS decides which mailboxes the assistant may edit.
    supabase
      .from("mailboxes")
      .select("id,email_address,onboarding_state,status")
      .order("created_at", { ascending: true })
      .returns<Pick<Mailbox, "id" | "email_address" | "onboarding_state" | "status">[]>(),
  ]);
  const billing = context ? await billingFor(context.org.id) : null;

  // Only mailboxes with an approved plan have folders and rules to change.
  const editable = (mailboxes ?? [])
    .filter((m) => !isSetupUnfinished(m.onboarding_state) && m.status !== "disconnected")
    .map((m) => ({ id: m.id, address: m.email_address }));

  return (
    <AssistantProvider mailboxes={editable}>
    <AppShell
      user={{
        name: user.fullName ?? user.email,
        email: user.email,
        avatarUrl: user.avatarUrl,
        planName: planFor(billing?.plan).name,
      }}
      workspaces={orgs.map(({ org, role }) => ({
        id: org.id,
        name: org.name,
        role,
        personal: org.is_personal,
      }))}
    >
      {children}
    </AppShell>
    </AssistantProvider>
  );
}
