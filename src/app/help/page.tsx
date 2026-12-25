import Link from "next/link";
import { SiteHeader } from "@/components/session-aware-nav";
import { SiteFooter } from "@/components/site-footer";
import { ContactOptions } from "@/components/contact-options";
import { BRAND } from "@/lib/brand";

export const metadata = {
  title: "Help",
  description: `How to reach ${BRAND.name}, and answers to the things that come up most.`,
};

/**
 * Where Help points, instead of a bare mailto:.
 *
 * The link used to hand straight off to the operating system's mail handler.
 * That is fine when somebody has one configured and miserable when they do
 * not — the click does nothing, or opens an app or a browser they were not
 * using. This page always renders something useful, and the few questions
 * below are the ones that otherwise arrive as email we answer by hand.
 */
export default function HelpPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />

      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-12">
        <h1 className="text-3xl font-semibold tracking-tight text-balance">
          Help
        </h1>
        <p className="text-muted-foreground mt-4 text-pretty">
          Write to us and a person answers. There is no queue and no ticket
          number — it is a small team.
        </p>

        <div className="mt-6">
          <ContactOptions email={BRAND.supportEmail} />
        </div>

        <h2 className="mt-12 text-lg font-semibold">
          Things that come up most
        </h2>

        <div className="mt-4 space-y-6">
          <Answer title="It made folders but isn't sorting anything into them">
            Sorting only looks at new mail as it arrives. If you have just
            made folders, the mail already sitting in your inbox was looked at
            before those folders existed, so nothing moves on its own. Open the
            mailbox and press <strong>Sort my inbox now</strong> — that goes
            back over what is already there and files it.
          </Answer>

          <Answer title="I deleted my folders and want to begin again">
            On the mailbox page, choose{" "}
            <strong>Set up again from scratch</strong>. It reads your folders
            as they are now and plans again, and nothing in your mailbox
            changes until you approve the new plan. Do this rather than
            disconnecting: disconnecting throws away everything it has learned
            about how you file.
          </Answer>

          <Answer title="Mail I file myself keeps staying put">
            That is deliberate. If you move a message yourself, that was your
            decision and it is left alone. Corrections are also how it learns —
            move something to where it belongs and it takes the hint.
          </Answer>

          <Answer title="Nothing older than a few weeks gets filed">
            Every plan has a catch-up window, and mail older than it is never
            touched — not on setup, not later. Your plan&apos;s window is shown
            on your{" "}
            <Link href="/app/settings/billing" className="underline underline-offset-4">
              billing page
            </Link>
            .
          </Answer>

          <Answer title="Sorting has stopped">
            Two usual reasons. Either the connection needs renewing, which the
            mailbox page says plainly and fixes with one button, or the
            month&apos;s allowance is used up — in which case mail simply stays
            in your inbox and nothing is ever charged automatically.
          </Answer>
        </div>

        <h2 className="mt-12 text-lg font-semibold">Anything about your data</h2>
        <p className="text-muted-foreground mt-3 text-pretty">
          What is stored, what never is, and how to delete all of it is in the{" "}
          <Link href="/privacy" className="text-foreground underline underline-offset-4">
            privacy policy
          </Link>
          . If you want your account and everything in it removed, say so in an
          email and it is done — you do not have to give a reason.
        </p>
      </main>

      <SiteFooter />
    </div>
  );
}

function Answer({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="text-muted-foreground mt-1.5 text-sm text-pretty">
        {children}
      </p>
    </section>
  );
}
