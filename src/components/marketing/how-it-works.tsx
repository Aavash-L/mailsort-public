import { Check, FolderClosed, Undo2 } from "lucide-react";
import { PLANS } from "@/lib/billing/plans";
import { GoogleLogo, MicrosoftLogo } from "@/components/auth/provider-logos";
import { Reveal } from "./reveal";
import { SectionHeading } from "./section-heading";

const FREE_DAYS = PLANS.free.limits.backfillWindowDays;
const PAID_DAYS = PLANS.pro.limits.backfillWindowDays;

/**
 * Three steps, each with a small picture of the screen it describes. The
 * pictures are decorative: every fact they show is also in the words.
 */
export function HowItWorks() {
  const steps = [
    {
      title: "Connect",
      body: (
        <>
          Sign in with Microsoft, or with Google while Gmail is in beta.
          {" "}Mailsort gets access to organize your mail. It never sends,
          replies to or deletes anything.
        </>
      ),
      picture: <ConnectPicture />,
    },
    {
      title: "Review your plan",
      body: (
        <>
          It reads the senders and subjects of your recent mail and suggests
          folders. Change anything in plain English.{" "}
          <strong className="text-foreground font-medium">
            Nothing moves until you approve.
          </strong>
        </>
      ),
      picture: <PlanPicture />,
    },
    {
      title: "Keep mail organized",
      body: (
        <>
          New mail is filed as it arrives. Recent mail is caught up too: the
          last {FREE_DAYS} days on Free, {PAID_DAYS} on paid plans. Anything
          uncertain waits in Review, and every move can be undone.
        </>
      ),
      picture: <ActivityPicture />,
    },
  ];

  return (
    <section id="how" aria-labelledby="how-title" className="scroll-mt-20 py-16 sm:py-24">
      <div className="mx-auto w-full max-w-page px-5 sm:px-8">
        <SectionHeading id="how-title" eyebrow="How it works" title="Three steps, and you approve the middle one.">
          You stay in charge of the plan. Once it&apos;s approved, Mailsort
          keeps new mail filed on its own.
        </SectionHeading>

        <ol className="relative mt-14 grid gap-10 md:grid-cols-3 md:gap-6">
          {/* The thread that ties the steps together, desktop only. */}
          <span
            aria-hidden="true"
            className="bg-border absolute top-4 right-[16%] left-[16%] hidden h-px md:block"
          />
          {steps.map((step, i) => (
            <li key={step.title} className="relative">
              <Reveal delay={i}>
                <div className="flex items-center gap-3 md:flex-col md:items-start">
                  <span className="bg-background border-border text-primary relative z-10 grid size-8 place-items-center rounded-full border text-sm font-semibold tabular-nums">
                    {i + 1}
                  </span>
                  <h3 className="text-lg font-semibold tracking-tight">{step.title}</h3>
                </div>
                <p className="text-muted-foreground mt-3 text-[0.9375rem] leading-relaxed text-pretty">
                  {step.body}
                </p>
                <div className="mt-6" aria-hidden="true">
                  {step.picture}
                </div>
              </Reveal>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-card border-border shadow-card rounded-2xl border p-3">
      {children}
    </div>
  );
}

function ConnectPicture() {
  return (
    <Frame>
      <div className="space-y-2">
        <div className="bg-primary text-primary-foreground flex h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium">
          <span className="grid size-6 place-items-center rounded-md bg-white">
            <MicrosoftLogo />
          </span>
          Outlook and Microsoft 365
          <span className="ml-auto text-xs font-normal opacity-85">Available</span>
        </div>
        <div className="border-border flex h-11 items-center gap-3 rounded-lg border px-3 text-sm font-medium">
          <span className="grid size-6 place-items-center">
            <GoogleLogo />
          </span>
          Gmail
          <span className="text-muted-foreground ml-auto text-xs font-normal">
            Limited beta
          </span>
        </div>
      </div>
    </Frame>
  );
}

function PlanPicture() {
  const folders = [
    ["Receipts", "Orders and payments"],
    ["Travel", "Bookings and itineraries"],
    ["Newsletters", "Things you subscribed to"],
    ["Review", "Anything uncertain"],
  ];
  return (
    <Frame>
      <ul className="divide-border divide-y">
        {folders.map(([name, hint]) => (
          <li key={name} className="flex items-center gap-2.5 px-1 py-2 text-sm">
            <FolderClosed className="text-primary size-4 shrink-0" />
            <span className="font-medium">{name}</span>
            <span className="text-muted-foreground ml-auto truncate text-xs">{hint}</span>
          </li>
        ))}
      </ul>
      <div className="bg-primary text-primary-foreground mt-2 flex h-9 items-center justify-center gap-1.5 rounded-lg text-sm font-medium">
        <Check className="size-4" />
        Approve plan
      </div>
    </Frame>
  );
}

function ActivityPicture() {
  const rows = [
    ["Ledgerly", "Invoice #4821", "Finance", "Matches your rule for invoices"],
    ["The Weekly Sift", "Five good reads", "Reading", "A newsletter you subscribed to"],
  ];
  return (
    <Frame>
      <ul className="space-y-2">
        {rows.map(([from, subject, folder, why]) => (
          <li key={from} className="border-border rounded-lg border p-2.5">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate font-medium">{from}</span>
              <span className="bg-accent text-accent-foreground shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium">
                → {folder}
              </span>
            </div>
            <p className="text-muted-foreground truncate text-xs">{subject}</p>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <p className="text-muted-foreground truncate text-[11px] italic">{why}</p>
              <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-[11px]">
                <Undo2 className="size-3" /> Undo
              </span>
            </div>
          </li>
        ))}
      </ul>
    </Frame>
  );
}
