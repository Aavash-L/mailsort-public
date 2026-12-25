import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { DataSettings } from "@/components/settings/data-settings";
import type { Mailbox } from "@/lib/db/types";

export const metadata = { title: "Data and privacy" };

export default async function DataPage() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const supabase = await createServerSupabase();
  const { data: mailboxes } = await supabase
    .from("mailboxes")
    .select("*")
    .order("created_at")
    .returns<Mailbox[]>();

  return <DataSettings email={user.email} mailboxes={mailboxes ?? []} />;
}
