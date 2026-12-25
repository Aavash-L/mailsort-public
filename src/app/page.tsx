import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, MailX, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BRAND } from "@/lib/brand";
import { SessionAwareCta, SiteHeader } from "@/components/session-aware-nav";
import { PLANS } from "@/lib/billing/plans";
import { InboxDemo } from "@/components/marketing/inbox-demo";
import { HowItWorks } from "@/components/marketing/how-it-works";
import { Benefits } from "@/components/marketing/benefits";
import { UseCases } from "@/components/marketing/use-cases";
import { TeamsExplainer } from "@/components/marketing/teams-explainer";
import { Pricing } from "@/components/marketing/pricing";
import { PlanComparison } from "@/components/marketing/plan-comparison";
import { Faq } from "@/components/marketing/faq";
import { Reveal } from "@/components/marketing/reveal";
import { SiteFooter } from "@/components/site-footer";

const DESCRIPTION =
  "An AI that files your email into folders you approve. It never composes, replies, or deletes.";

export const metadata: Metadata = {
  // Absolute: the layout's template would otherwise say the name twice.
  title: { absolute: `${BRAND.name} — ${BRAND.tagline}` },
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  // Metadata merges shallowly: these objects replace the layout's rather than
  // adding to them, so the shared fields are repeated here.
  openGraph: {
    type: "website",
    siteName: BRAND.name,
    locale: "en_US",
    title: `${BRAND.name} — ${BRAND.tagline}`,
    description: DESCRIPTION,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: `${BRAND.name} — ${BRAND.tagline}`,
    description: DESCRIPTION,
  },
};

const FREE_EMAILS = PLANS.free.limits.emailsLifetime;

/** The promises the adapters and scopes are tested against. */
const NEVER = [
  "Compose or send an email",
  "Reply to anyone on your behalf",
  "Delete a message, ever",
  "Touch mail outside your catch-up window",
  "Store the contents of your mail",
  "Move something you can't move back",
];

/**
 * Three promises, each one the code keeps. Worded around what Mailsort does
 * rather than what a permission technically allows: the preview line is
 * used to decide, so a claim that mail goes unread would be false.
 */
const TRUST = [
  { icon: ShieldCheck, text: "You approve the folder plan before anything moves." },
  { icon: CheckCircle2, text: "Sorts from sender, subject and preview. Message contents are never stored." },
  { icon: MailX, text: "Never sends, replies to or deletes email." },
];

/**
 * The front door: what it is, a demonstration of it, why it is safe to
 * connect, and what it costs — in that order.
 */
export default function LandingPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />

      <main className="flex-1">
        <section aria-labelledby="hero-title" className="overflow-hidden pt-8 pb-16 sm:pt-14 sm:pb-24">
          <div className="mx-auto grid w-full max-w-page items-center gap-12 px-5 sm:px-8 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:gap-16">
            <div>
              <h1
                id="hero-title"
                className="text-[2.75rem] leading-[1.02] font-semibold tracking-[-0.035em] sm:text-6xl lg:text-[4.25rem]"
              >
                Your inbox,
                <br />
                <span className="text-primary">calmly</span> under control.
              </h1>

              <p className="text-muted-foreground mt-6 max-w-xl text-lg leading-relaxed text-pretty sm:text-xl">
                Tell {BRAND.name} how you want your email organized. Review the
                folders it suggests, then let it keep new mail sorted.
              </p>

              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <SessionAwareCta
                  signedOutLabel="Start sorting free"
                  placement="hero"
                  className="w-full sm:w-auto"
                />
                <Button
                  size="xl"
                  variant="outline"
                  className="w-full sm:w-auto"
                  nativeButton={false}
                  data-cta="hero-secondary"
                  render={<Link href="#how" />}
                >
                  See how it works
                </Button>
              </div>

              <div className="text-muted-foreground mt-4 space-y-1 text-sm text-pretty">
                <p>{FREE_EMAILS} emails free, one time. No card required.</p>
                <p>
                  Outlook and Microsoft 365 available now.{" "}
                  <Link href="/gmail-beta" className="text-foreground underline underline-offset-4">
                    Gmail in limited beta
                  </Link>
                  .
                </p>
              </div>

              <ul className="border-border mt-8 space-y-2.5 border-t pt-6">
                {TRUST.map(({ icon: Icon, text }) => (
                  <li key={text} className="flex items-start gap-3 text-[0.9375rem]">
                    <Icon className="text-primary mt-0.5 size-[1.125rem] shrink-0" aria-hidden="true" />
                    <span className="text-pretty">{text}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Anchored so pricing can point back to it rather than ship a
                second copy of the same demonstration. */}
            <div id="demo" className="ms-fade-in scroll-mt-20 [--stagger:3]">
              <InboxDemo />
            </div>
          </div>
        </section>

        <div className="border-border border-t">
          <HowItWorks />

          <section aria-labelledby="never-title" className="pb-16 sm:pb-24">
            <div className="mx-auto w-full max-w-page px-5 sm:px-8">
              <Reveal>
                <div className="border-border bg-card shadow-card grid gap-8 rounded-2xl border p-6 sm:p-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,2fr)] lg:gap-12">
                  <div>
                    <h2 id="never-title" className="text-xl font-semibold tracking-tight text-balance">
                      What {BRAND.name} will never do
                    </h2>
                    <p className="text-muted-foreground mt-2 text-sm leading-relaxed text-pretty">
                      Limits built into how {BRAND.name} works, not settings
                      you have to find.
                    </p>
                  </div>
                  <ul className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
                    {NEVER.map((item) => (
                      <li key={item} className="flex items-start gap-2.5 text-[0.9375rem]">
                        <X className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <span className="text-pretty">{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </Reveal>
            </div>
          </section>
        </div>
        <Benefits />
        <UseCases />
        <TeamsExplainer />
        <Pricing />
        <PlanComparison />
        <div className="border-border bg-card border-t">
          <Faq />
        </div>

        <section aria-labelledby="final-title" className="px-5 py-16 sm:px-8 sm:py-24">
          <Reveal>
            <div className="bg-primary text-primary-foreground mx-auto max-w-page overflow-hidden rounded-3xl px-6 py-14 text-center sm:px-12 sm:py-20">
              <h2
                id="final-title"
                className="mx-auto max-w-2xl text-[2rem] leading-[1.1] font-semibold tracking-[-0.025em] text-balance sm:text-5xl"
              >
                Give your inbox a calmer default.
              </h2>
              <p className="mx-auto mt-4 max-w-lg text-[1.0625rem] text-pretty opacity-85">
                Connect a mailbox, review the plan, and approve it when it
                looks right. {FREE_EMAILS} emails free, no card.
              </p>
              <div className="mt-8 flex justify-center">
                <SessionAwareCta
                  signedOutLabel="Start sorting free"
                  placement="final"
                  className="text-primary bg-white shadow-[0_1px_2px_rgb(0_0_0/0.2)] hover:bg-[#eef3ef] focus-visible:ring-white/60 dark:bg-background dark:text-foreground dark:hover:bg-card dark:focus-visible:ring-background/60"
                />
              </div>
            </div>
          </Reveal>
        </section>
      </main>

      <SiteFooter disclosure />
    </div>
  );
}
