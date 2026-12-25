import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { PLANS } from "@/lib/billing/plans";
import { EmailLink } from "@/components/email-link";

export const metadata = {
  title: "Terms",
  description: `The terms you agree to when you use ${BRAND.name}.`,
};

const UPDATED = "11 September 2026";

export default function TermsPage() {
  const free = PLANS.free.limits;

  return (
    <>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Terms of service</h1>
        <p className="text-muted-foreground text-sm">Last updated {UPDATED}</p>
      </header>

      <Section title="What this is">
        <p>
          {BRAND.name} connects to your Gmail or Outlook mailbox and files
          incoming mail into folders you have approved. It also files recent
          mail, within the window shown on your plan. It does not compose, send,
          reply to, or delete email, and it is not a mail client.
        </p>
        <p>
          By using {BRAND.name} you agree to these terms and to the{" "}
          <Link href="/privacy" className="underline">
            privacy policy
          </Link>
          .
        </p>
      </Section>

      <Section title="Your account">
        <p>
          You need an account with Google or Microsoft to sign in. You are
          responsible for what happens under your account and for the accuracy
          of what you tell us. You must be at least 16.
        </p>
        <p>
          When you connect a mailbox you confirm you are entitled to grant
          access to it. For a shared or company mailbox, that means you have
          your organisation&apos;s permission.
        </p>
      </Section>

      <Section title="What we do to your mail">
        <p>
          We apply labels and move messages between folders. We never delete a
          message, and we never move anything to spam or trash. Every action is
          recorded in your activity feed with the reason for it, and every
          action can be undone — one message, one batch, or everything from a
          given day.
        </p>
        <p>
          Classification is automated and will sometimes be wrong. When the
          system is not confident it files the message to a review folder rather
          than guessing. You remain responsible for reading your own mail; do
          not rely on {BRAND.name} as the only way you would notice something
          important.
        </p>
      </Section>

      <Section title="Acceptable use">
        <p>You agree not to:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Connect a mailbox you do not have the right to access.</li>
          <li>
            Use the service to process mail on behalf of someone who has not
            agreed to it.
          </li>
          <li>
            Attempt to circumvent plan limits, reverse engineer the service, or
            disrupt it for others.
          </li>
          <li>Use it for anything unlawful.</li>
        </ul>
      </Section>

      <Section title="Plans and payment">
        <p>
          The free plan covers {free.emailsLifetime} sorted emails in total,
          one mailbox, {free.maxFolders} folders and a{" "}
          {free.backfillWindowDays}-day catch-up. It is a one-time allowance and
          does not refill. When it runs out, sorting stops; nothing is deleted
          and you are not charged.
        </p>
        <p>
          Paid plans are billed in advance, monthly or yearly, through Stripe.
          Seat-based plans are billed on the number of people in the workspace.
          Prices are in US dollars and exclude any tax we are required to
          collect.
        </p>
        <p>
          Subscriptions renew automatically at the end of each period until
          cancelled. You can cancel at any time and keep everything until the
          period ends. We do not give partial refunds for time already elapsed,
          but if something has genuinely gone wrong, write to us.
        </p>
        <p>
          We may change prices. Existing subscribers get at least 30 days&apos;
          notice by email before a change takes effect, and can cancel before
          then.
        </p>
      </Section>

      <Section title="Availability">
        <p>
          We work to keep {BRAND.name} running, but it is provided as is,
          without a service level commitment unless you have signed an
          enterprise agreement that includes one. Mail providers rate limit,
          change their APIs, and have outages of their own; when that happens
          sorting may be delayed.
        </p>
        <p>
          We may change or discontinue features. If we discontinue something you
          are paying for, we will give notice and refund the unused portion.
        </p>
      </Section>

      <Section title="Ending it">
        <p>
          You can stop at any time: disconnect a mailbox, or delete everything
          from Data and privacy. Deletion is immediate and irreversible.
        </p>
        <p>
          We may suspend or close an account that breaches these terms, that we
          are legally required to close, or that has gone unpaid. Except where
          the law or a serious breach prevents it, we will tell you first and
          give you a chance to export or delete your data.
        </p>
      </Section>

      <Section title="Liability">
        <p>
          To the extent the law allows, {BRAND.name} is not liable for indirect
          or consequential loss, including mail you did not read because of how
          it was filed. Our total liability in any 12-month period is limited to
          what you paid us in that period.
        </p>
        <p>
          Nothing here excludes liability that cannot lawfully be excluded,
          including for fraud, for wilful misconduct, or under the{" "}
          {BRAND.jurisdiction.state} Consumer Fraud Act and any other consumer
          protection law that applies to you.
        </p>
      </Section>

      <Section title="Changes and governing law">
        <p>
          We will tell you by email before a material change to these terms
          takes effect. Continuing to use the service after that means you
          accept the change.
        </p>
        <p>
          These terms are governed by the laws of the State of{" "}
          {BRAND.jurisdiction.state}, {BRAND.jurisdiction.country}, without
          regard to its conflict of laws rules. Any dispute arising out of them
          or out of your use of {BRAND.name} will be brought exclusively in{" "}
          {BRAND.jurisdiction.courts}, and you and we each consent to the
          personal jurisdiction of those courts.
        </p>
        <p>
          If you are a consumer resident in a jurisdiction whose law gives you
          rights that cannot be waived by agreement, nothing here takes those
          rights away.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          Everything goes through <EmailLink email={BRAND.supportEmail} />, including notices under
          these terms. We will use the email address on your account to reach
          you; keep it current.
        </p>
      </Section>
    </>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-base font-medium">{title}</h2>
      <div className="text-muted-foreground space-y-3 text-sm text-pretty">
        {children}
      </div>
    </section>
  );
}
