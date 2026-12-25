import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { WaitlistForm } from "@/components/waitlist-form";
import { SiteHeader } from "@/components/session-aware-nav";
import { SiteFooter } from "@/components/site-footer";

export const metadata = {
  title: "Gmail waitlist",
  description:
    "Gmail access is limited while Google reviews Mailsort. Leave your address and we'll write the day a place opens.",
};

/**
 * Where the Google cap sends people. It costs us a queue rather than a
 * stranger who never comes back, and it says why rather than "unavailable".
 */
export default async function WaitlistPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  const { email } = await searchParams;

  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />

      <main className="mx-auto w-full max-w-xl flex-1 px-6 py-16">
        <h1 className="text-3xl font-semibold tracking-tight text-balance">
          Gmail is full for now
        </h1>
        <p className="text-muted-foreground mt-4 text-pretty">
          Google limits how many people can connect a Gmail account to an app
          that is still going through its review, and {BRAND.name} has reached
          that limit. It is a cap on us, not on you &mdash; nothing to do with
          your account.
        </p>
        <p className="text-muted-foreground mt-4 text-pretty">
          We are in that review now. Leave your address and you will hear from
          us the day Gmail opens back up.
        </p>

        <div className="mt-8">
          <WaitlistForm defaultEmail={email ?? ""} />
        </div>

        <div className="border-border mt-10 border-t pt-6">
          <p className="text-sm font-medium">Using Outlook instead?</p>
          <p className="text-muted-foreground mt-1 text-sm text-pretty">
            Microsoft has no such limit, so Outlook and Microsoft 365 accounts
            can start right now.
          </p>
          <Link
            href="/sign-up"
            className="mt-3 inline-block text-sm underline underline-offset-4"
          >
            Connect an Outlook mailbox
          </Link>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
