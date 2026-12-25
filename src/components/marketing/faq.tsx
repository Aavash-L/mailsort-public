import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { CATCH_UP_CAP, PLANS } from "@/lib/billing/plans";
import { BRAND } from "@/lib/brand";
import { SectionHeading } from "./section-heading";

const FREE_DAYS = PLANS.free.limits.backfillWindowDays;
const PAID_DAYS = PLANS.pro.limits.backfillWindowDays;
const FREE_EMAILS = PLANS.free.limits.emailsLifetime;

/**
 * The questions that stop a purchase, answered from what the code and the
 * privacy policy actually say. Native <details>, so every answer is
 * keyboard-operable and readable with no JavaScript at all.
 */
const QUESTIONS: Array<{ q: string; a: React.ReactNode }> = [
  {
    q: "Which email providers work today?",
    a: (
      <>
        Outlook.com, Hotmail and Microsoft 365 work today, with Microsoft&apos;s
        standard consent screen. Gmail is in limited beta: until Google
        finishes reviewing Mailsort, it shows an &ldquo;unverified app&rdquo;
        warning and places are limited.{" "}
        <Link href="/gmail-beta" className="text-foreground underline underline-offset-4">
          What the Gmail warning means
        </Link>
        .
      </>
    ),
  },
  {
    q: "What email information does Mailsort process?",
    a: (
      <>
        To file a message, Mailsort uses its sender, subject and date, plus
        the short preview line your mail provider already generates. The
        sender, subject and preview are sent to Anthropic&apos;s model to pick a
        folder, and the preview is discarded once the decision is made.
        Mailsort stores the sender, subject, date, the folder chosen and a
        one-line reason. It never stores message bodies or attachments.{" "}
        <Link href="/privacy" className="text-foreground underline underline-offset-4">
          Privacy policy
        </Link>
        .
      </>
    ),
  },
  {
    q: "Does anything move before I approve?",
    a: (
      <>
        No. Connecting a mailbox starts a scan of recent senders and subjects,
        which moves nothing, and a proposed folder plan. Folders are created
        and mail is moved only after you approve that plan. Afterwards you can
        pause sorting, and undo any move, at any time.
      </>
    ),
  },
  {
    q: "How far back does sorting go?",
    a: (
      <>
        Free catches up on the last {FREE_DAYS} days of mail, and paid plans
        on the last {PAID_DAYS}. That first catch-up stops at{" "}
        {CATCH_UP_CAP.toLocaleString()} emails, so a very busy mailbox files
        the most recent of them rather than all of them. From then on, new
        mail is sorted as it arrives, and anything older than the window is
        never touched.
      </>
    ),
  },
  {
    q: "What counts as an email sorted?",
    a: (
      <>
        One email counts once, the first time {BRAND.name} makes a decision
        about it: filing it into a folder, sending it to review, or deciding
        to leave it where it is. Whether that decision came from one of your
        rules, from a sender it already recognises, or from the model makes no
        difference to the count.
      </>
    ),
  },
  {
    q: "Do rules and remembered senders count?",
    a: (
      <>
        Yes. A decision is a decision however it was reached, and most mail is
        settled by a rule or a sender {BRAND.name} already knows rather than by
        the model. Counting only the model&apos;s work would make the number on
        your dashboard mean something different each month.
      </>
    ),
  },
  {
    q: "Do the setup scan, retries and undo count?",
    a: (
      <>
        No. The scan that proposes your folders reads mail without filing any,
        so it counts nothing. A message already decided is never counted
        twice, however many times a job retries. Undoing a move gives you the
        mail back and does not cost another email.
      </>
    ),
  },
  {
    q: "What happens when I reach my allowance?",
    a: (
      <>
        Sorting pauses and new mail simply stays in your inbox, untouched.
        Nothing already filed moves, nothing is deleted, and you are never
        charged extra automatically. You can upgrade to carry on, or wait for
        the allowance to renew. We email you when you are four fifths of the
        way through, so it should not arrive as a surprise.
      </>
    ),
  },
  {
    q: "When does the allowance renew?",
    a: (
      <>
        On your billing date — the day of the month you subscribed — not on
        the first of the month. Your dashboard shows the exact date. Free is
        different: its {FREE_EMAILS} emails are a one-time trial and do not
        refill.
      </>
    ),
  },
  {
    q: "Will I ever be charged extra automatically?",
    a: (
      <>
        No. There is no overage billing and no way to be charged for going
        over. {BRAND.name} pauses instead, and any change to what you pay is
        one you make yourself.
      </>
    ),
  },
  {
    q: "What happens when the free allowance runs out?",
    a: (
      <>
        Free sorts {FREE_EMAILS} emails once; the allowance doesn&apos;t refill.
        When it runs out, sorting stops. Your folders and filed mail stay
        exactly where they are, nothing is deleted, and nothing is charged
        unless you choose a plan.
      </>
    ),
  },
  {
    q: "How does cancellation work?",
    a: (
      <>
        Cancel any time from Billing, which opens Stripe&apos;s customer
        portal. You keep your plan until the end of the period you&apos;ve
        paid for and aren&apos;t charged again. Time already paid for
        isn&apos;t refunded part-way through a period.{" "}
        <Link href="/terms" className="text-foreground underline underline-offset-4">
          Terms
        </Link>
        .
      </>
    ),
  },
];

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="scroll-mt-20 py-16 sm:py-24">
      <div className="mx-auto grid w-full max-w-page gap-10 px-5 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-20">
        <SectionHeading id="faq-title" eyebrow="FAQ" title="Before you connect a mailbox.">
          Still unsure? Write to{" "}
          <a href={`mailto:${BRAND.supportEmail}`} className="text-foreground underline underline-offset-4">
            {BRAND.supportEmail}
          </a>
          .
        </SectionHeading>

        <div className="border-border divide-border divide-y border-y">
          {QUESTIONS.map(({ q, a }) => (
            <details key={q} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-left text-[1.0625rem] font-medium [&::-webkit-details-marker]:hidden">
                {q}
                <ChevronDown
                  aria-hidden="true"
                  className="text-muted-foreground size-5 shrink-0 transition-transform duration-200 ease-calm group-open:rotate-180"
                />
              </summary>
              <div className="text-muted-foreground -mt-1 pb-6 text-[0.9375rem] leading-relaxed text-pretty">
                {a}
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
