import { BRAND } from "@/lib/brand";
import { EmailLink } from "@/components/email-link";

export const metadata = {
  title: "Privacy",
  description: `What ${BRAND.name} collects, what it never collects, and how to delete it.`,
};

const UPDATED = "11 September 2026";

export default function PrivacyPage() {
  return (
    <>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Privacy</h1>
        <p className="text-muted-foreground text-sm">Last updated {UPDATED}</p>
      </header>

      <Section title="The short version">
        <p>
          {BRAND.name} reads who sent your mail, what the subject line says, and
          when it arrived. It uses that to file the message into a folder you
          approved. It does not store the contents of your messages, it cannot
          send or delete mail, and it never touches anything older than the
          catch-up window shown on your plan.
        </p>
      </Section>

      <Section title="What we store">
        <List
          items={[
            "Your name, email address and profile picture, from whichever account you signed in with.",
            "For each message we file: the sender's address and domain, the subject line, the date it arrived, which folder it went to, and one sentence explaining why.",
            "The folders and rules you approve, and any corrections you make.",
            "Your folder names, and a one-line description of what each folder holds. To write that line we read the sender, domain and subject of up to 20 messages already filed in the folder — never their contents — and keep only the description and the sender domains, not the messages.",
            "An audit log of consequential actions — mailboxes connected, plans changed, data deleted.",
            "Billing records, if you pay us. Card details go to Stripe and never reach our servers.",
          ]}
        />
      </Section>

      <Section title="What we never store">
        <List
          items={[
            "The body of any message.",
            "Attachments, of any kind.",
            "Anything from a message older than your plan's catch-up window.",
          ]}
        />
        <p>
          This is enforced by how the software is built, not only by policy. The
          permissions we request return message headers and labels; the code
          that talks to your mail provider has no path that fetches a body, and
          the database has no column that could hold one.
        </p>
      </Section>

      <Section title="What briefly leaves our systems">
        <p>
          To decide where a message belongs, we send the sender, the subject and
          the short preview line your mail provider already generates to
          Anthropic, which runs the classification model. That preview is used
          for the decision and discarded. It is never written to our database
          and never appears in a log.
        </p>
        <p>
          Anthropic does not train models on data sent through its API. We do
          not use your mail for advertising, profiling, or any purpose other
          than organising your inbox.
        </p>
      </Section>

      <Section title="Google user data">
        <p>
          {BRAND.name}&apos;s use of information received from Google APIs
          adheres to the{" "}
          <a
            href="https://developers.google.com/terms/api-services-user-data-policy"
            className="underline"
            rel="noreferrer noopener"
            target="_blank"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. Specifically: Gmail data is
          used only to provide and improve the mail-organising features you can
          see, is never transferred to others except as needed to provide those
          features or as required by law, is never used for advertising, and is
          never read by a human except with your explicit permission, to resolve
          a support issue you raised, or where required by law.
        </p>
      </Section>

      <Section title="Who else processes your data">
        <p>
          We use these companies to run the service. Each sees only what it
          needs.
        </p>
        <Table
          rows={[
            ["Supabase", "Database, authentication and encrypted token storage"],
            ["Anthropic", "Classifies each message from sender, subject and preview"],
            ["Cloudflare", "Runs the application"],
            ["Inngest", "Schedules the background jobs that sort mail"],
            [
              "Fly.io",
              "Runs the mail service for Yahoo and other IMAP mailboxes, which holds the connection to your mail provider",
            ],
            ["Stripe", "Payments. Card details never reach our servers"],
            [
              "Google / Microsoft / Yahoo",
              "Your mailbox, under the permission or app password you gave",
            ],
          ]}
        />
      </Section>

      <Section title="Your folders">
        <p className="text-muted-foreground text-pretty">
          Mailsort reads the list of folders in your mailbox when you connect
          it, and again on each sync, so it can file into the folders you
          actually have and notice ones you add or rename in your mail app. To
          understand what each folder is for, it looks at the sender and
          subject of up to 20 messages already filed there and writes a single
          line describing them. You see those lines during setup and can
          correct any that are wrong.
        </p>
        <p className="text-muted-foreground mt-3 text-pretty">
          Mailsort never renames, moves, merges or deletes a folder you made.
          It only creates new folders you have approved, and it cannot delete a
          folder at all.
        </p>
      </Section>

      <Section title="Access to your mailbox">
        <p>
          We hold an access token issued by your mail provider, encrypted at
          rest and readable only by our servers. It permits labelling and moving
          messages. It does not permit sending, replying, or permanent deletion.
          You can revoke it at any time from your Google or Microsoft account
          settings, or by disconnecting the mailbox in {BRAND.name}, which
          destroys our copy.
        </p>
      </Section>

      <Section title="Keeping and deleting">
        <p>
          We keep your data until you delete it. &ldquo;Delete everything&rdquo;
          in Data and privacy removes every mailbox, folder record, decision,
          rule and your login, and destroys the stored access tokens. It happens
          immediately and cannot be undone. Folders we created stay in your
          mailbox; you can delete those yourself.
        </p>
        <p>
          Backups may retain deleted data for up to 30 days before being
          overwritten. Audit records required for tax or accounting are kept as
          long as the law requires.
        </p>
      </Section>

      <Section title="Where we are, and which law applies">
        <p>
          {BRAND.name} is operated from {BRAND.jurisdiction.state},{" "}
          {BRAND.jurisdiction.country}, and your data is stored on servers in
          the United States. If you use the service from outside the US, you are
          sending your data to the US to be processed here.
        </p>
      </Section>

      <Section title="Your rights">
        <p>
          Wherever you live, you can see everything we hold about you in the app
          and delete all of it from Data and privacy. For anything else &mdash;
          a copy in a portable format, a correction, or an objection to how we
          process something &mdash; write to <EmailLink email={BRAND.supportEmail} /> and we will
          respond within 30 days. We will not charge you for this or treat you
          differently for asking.
        </p>
        <p>
          If you are covered by the {BRAND.jurisdiction.state} Data Privacy Act,
          the California Consumer Privacy Act, the UK or EU GDPR, or a similar
          law, those rights include access, correction, deletion, portability
          and the right to appeal a refusal. We do not sell personal data, we do
          not share it for cross-context behavioural advertising, and we do not
          use it for automated decisions that produce legal effects about you.
        </p>
      </Section>

      <Section title="Children">
        <p>
          {BRAND.name} is not intended for anyone under 16. We do not knowingly
          collect data from children.
        </p>
      </Section>

      <Section title="Changes">
        <p>
          If we change this in a way that materially affects you, we will tell
          you by email before it takes effect.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          {BRAND.name} is run over email. Write to <EmailLink email={BRAND.supportEmail} /> with
          anything at all &mdash; a privacy request, a complaint, or a question
          about what we hold. That address reaches a person, and we answer
          within 30 days at the outside, usually far sooner.
        </p>
        <p>
          If you are in the UK or EU and think we have got something wrong, you
          also have the right to complain to your local data protection
          authority.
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

function List({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function Table({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-2">
      {rows.map(([name, purpose]) => (
        <div key={name} className="contents">
          <dt className="text-foreground font-medium">{name}</dt>
          <dd>{purpose}</dd>
        </div>
      ))}
    </dl>
  );
}
