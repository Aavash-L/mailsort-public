import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { googleTokensExpireWeekly } from "@/lib/env";
import { toProgress } from "@/lib/sorting/backfill";
import { isSetupUnfinished } from "@/lib/onboarding/state";
import { MailboxDetail } from "@/components/mailbox/mailbox-detail";
import { billingFor } from "@/lib/billing/stripe";
import { backfillWindowDays } from "@/lib/billing/plans";
import type {
  BackfillJob,
  Correction,
  EmailDecision,
  Folder,
  Mailbox,
  Rule,
} from "@/lib/db/types";

export const metadata = { title: "Mailbox" };

export default async function MailboxPage({
  params,
  searchParams,
}: {
  params: Promise<{ mailboxId: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [{ mailboxId }, { tab }] = await Promise.all([params, searchParams]);
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const supabase = await createServerSupabase();
  const { data: mailbox } = await supabase
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) notFound();

  if (isSetupUnfinished(mailbox.onboarding_state)) {
    redirect(`/app/onboarding/${mailboxId}`);
  }

  const [
    { data: folders },
    { data: rules },
    { data: jobs },
    { data: decisions },
    { data: corrections },
    { data: review },
    { count: reviewCount },
    { count: filedCount },
    billing,
  ] = await Promise.all([
    supabase.from("folders").select("*").eq("mailbox_id", mailboxId)
      .order("path").returns<Folder[]>(),
    supabase.from("rules").select("*").eq("mailbox_id", mailboxId)
      .order("priority").returns<Rule[]>(),
    supabase.from("backfill_jobs").select("*").eq("mailbox_id", mailboxId)
      .order("created_at", { ascending: false }).limit(1).returns<BackfillJob[]>(),
    supabase.from("email_decisions").select("*").eq("mailbox_id", mailboxId)
      .order("created_at", { ascending: false }).limit(50).returns<EmailDecision[]>(),
    supabase.from("corrections").select("*").eq("mailbox_id", mailboxId)
      .eq("prompted", false).eq("dismissed", false)
      .order("created_at", { ascending: false }).limit(5).returns<Correction[]>(),
    supabase.from("email_decisions").select("*").eq("mailbox_id", mailboxId)
      .eq("status", "review").order("created_at", { ascending: false })
      .limit(50).returns<EmailDecision[]>(),
    // The list above shows the newest 50; the count says how many there are.
    supabase.from("email_decisions").select("id", { count: "exact", head: true })
      .eq("mailbox_id", mailboxId).eq("status", "review"),
    supabase.from("email_decisions").select("id", { count: "exact", head: true })
      .eq("mailbox_id", mailboxId).eq("status", "applied"),
    billingFor(mailbox.org_id),
  ]);

  const job = jobs?.[0];

  return (
    <MailboxDetail
      mailbox={mailbox}
      folders={folders ?? []}
      rules={rules ?? []}
      backfill={job ? toProgress(job) : null}
      decisions={decisions ?? []}
      corrections={corrections ?? []}
      review={review ?? []}
      reviewCount={reviewCount ?? review?.length ?? 0}
      filedCount={filedCount ?? 0}
      testingMode={googleTokensExpireWeekly()}
      tab={tab}
      windowDays={backfillWindowDays(billing?.plan)}
    />
  );
}
