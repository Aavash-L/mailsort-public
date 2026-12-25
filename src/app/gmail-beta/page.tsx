import Link from "next/link";
import { Check, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/session-aware-nav";
import { SiteFooter } from "@/components/site-footer";
import { BRAND } from "@/lib/brand";

export const metadata = {
  title: "Why Gmail shows a warning",
  description:
    "Google shows an 'unverified app' screen for apps still going through review. Here is what it means and why it appears.",
};

/**
 * The screen people hit mid-signup, explained before they hit it.
 *
 * A scary warning with no explanation is where a signup dies. Explaining it
 * honestly — including that the warning is accurate, because we genuinely
 * have not finished review — costs less than pretending it is nothing.
 */
export default function GmailBetaPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />

      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-12">
        <h1 className="text-3xl font-semibold tracking-tight text-balance">
          Why Google shows a warning
        </h1>
        <p className="text-muted-foreground mt-4 text-pretty">
          When you connect Gmail you&apos;ll see a screen saying{" "}
          <span className="text-foreground">
            &ldquo;Google hasn&apos;t verified this app&rdquo;
          </span>
          . That warning is accurate, and it is worth understanding rather than
          clicking past.
        </p>

        <section className="border-border mt-10 border-t pt-8">
          <h2 className="text-sm font-medium">What it actually means</h2>
          <p className="text-muted-foreground mt-3 text-sm text-pretty">
            Any app that wants permission to organise your mail has to pass a
            Google security review. It involves an independent assessor going
            through how the app stores and handles data, and it takes weeks.
            {" "}{BRAND.name} is in that process now. Until it finishes, Google
            shows the warning to everyone, regardless of what the app does.
          </p>
          <p className="text-muted-foreground mt-3 text-sm text-pretty">
            It does not mean Google found a problem. It means Google has not
            looked yet.
          </p>
        </section>

        <section className="border-border mt-8 border-t pt-8">
          <h2 className="text-sm font-medium">What to click</h2>
          <ol className="text-muted-foreground mt-3 space-y-2 text-sm">
            <li>1. On the warning screen, click <span className="text-foreground">Advanced</span>.</li>
            <li>
              2. Click{" "}
              <span className="text-foreground">
                Go to {BRAND.name} (unsafe)
              </span>
              . The wording is Google&apos;s, and it is the same wording for
              every app awaiting review.
            </li>
            <li>3. Approve the permissions and you&apos;re through.</li>
          </ol>
        </section>

        <section className="border-border mt-8 border-t pt-8">
          <h2 className="text-sm font-medium">
            What you are actually approving
          </h2>
          <ul className="mt-3 space-y-2 text-sm">
            {[
              "Permission to label and move mail — nothing else",
              "No permission to send, reply, or delete anything",
              "Sender, subject and date only. Message contents are never stored",
              "Every move is reversible, and you can disconnect at any time",
            ].map((item) => (
              <li key={item} className="flex gap-2">
                <Check className="mt-0.5 size-3.5 shrink-0" />
                <span className="text-pretty">{item}</span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground mt-4 text-sm text-pretty">
            You can revoke access whenever you like from your{" "}
            <a
              href="https://myaccount.google.com/permissions"
              className="underline underline-offset-4"
              target="_blank"
              rel="noreferrer noopener"
            >
              Google account permissions
            </a>
            , without asking us.
          </p>
        </section>

        <section className="border-border mt-8 border-t pt-8">
          <div className="flex gap-3">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            <div>
              <h2 className="text-sm font-medium">
                Rather not see a warning at all?
              </h2>
              <p className="text-muted-foreground mt-2 text-sm text-pretty">
                Microsoft has no equivalent review backlog, so Outlook and
                Microsoft 365 accounts connect with an ordinary consent screen
                and no cap on numbers.
              </p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button nativeButton={false} render={<Link href="/sign-up" />}>
              Connect Outlook instead
            </Button>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href="/sign-up" />}
            >
              Carry on with Gmail
            </Button>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
