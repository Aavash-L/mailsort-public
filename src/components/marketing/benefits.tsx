import { ArrowDown, Check, FolderClosed, Inbox, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Reveal } from "./reveal";
import { SectionHeading } from "./section-heading";

/**
 * Three outcomes, each shown rather than listed. Only things the product does
 * today: plain-English rules, folders in the mail app itself, and a record of
 * every move with a reason and an undo.
 */
const BENEFITS = [
  {
    title: "Organize mail in your own words",
    body:
      "Say what you want, the way you'd say it to an assistant. Mailsort turns it into folders and rules you can read, edit, or remove at any time.",
    points: ["No filters to build", "Rules always beat the AI's guess"],
    picture: <WordsPicture />,
  },
  {
    title: "Keep useful mail easy to find",
    body:
      "Folders are created in Outlook or Gmail itself, so everything is where you already look, on every device. In Gmail you can also label mail and leave it in your inbox.",
    points: ["Works in the app you already use", "Nothing to install"],
    picture: <FindPicture />,
  },
  {
    title: "Stay in control of what changes",
    body:
      "Every filed message comes with a one-line reason. Uncertain mail waits in Review. Any move can be undone, and each correction teaches Mailsort for next time.",
    points: ["Undo one message, or a whole day", "Pause sorting whenever you like"],
    picture: <ControlPicture />,
  },
];

export function Benefits() {
  return (
    <section aria-labelledby="benefits-title" className="bg-card border-border border-y py-16 sm:py-24">
      <div className="mx-auto w-full max-w-page px-5 sm:px-8">
        <SectionHeading id="benefits-title" eyebrow="Why Mailsort" title="A tidy inbox without learning a new one.">
          Mailsort doesn&apos;t replace your email app. It files mail inside the
          one you already use.
        </SectionHeading>

        <div className="mt-12 space-y-16 sm:space-y-20">
          {BENEFITS.map((benefit, i) => (
            <Reveal key={benefit.title}>
              <article className="grid items-center gap-8 md:grid-cols-2 md:gap-16">
                <div className={cn(i % 2 === 1 && "md:order-2")}>
                  <h3 className="text-2xl leading-tight font-semibold tracking-[-0.02em] text-balance">
                    {benefit.title}
                  </h3>
                  <p className="text-muted-foreground mt-3 text-[1.0625rem] leading-relaxed text-pretty">
                    {benefit.body}
                  </p>
                  <ul className="mt-5 space-y-2">
                    {benefit.points.map((point) => (
                      <li key={point} className="flex items-center gap-2.5 text-[0.9375rem]">
                        <Check className="text-primary size-4 shrink-0" />
                        {point}
                      </li>
                    ))}
                  </ul>
                </div>
                <div aria-hidden="true" className={cn(i % 2 === 1 && "md:order-1")}>
                  {benefit.picture}
                </div>
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

function Stage({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-background border-border rounded-2xl border p-5 sm:p-8">
      {children}
    </div>
  );
}

function WordsPicture() {
  return (
    <Stage>
      <div className="bg-primary text-primary-foreground ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-sm">
        Keep receipts out of my inbox
      </div>
      <div className="text-muted-foreground my-4 flex items-center justify-center gap-2 text-xs">
        <ArrowDown className="size-3.5" /> becomes
      </div>
      <div className="bg-card border-border shadow-card rounded-xl border p-4">
        <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          Rule
        </p>
        <p className="mt-1.5 text-sm">
          Subject contains <span className="bg-muted rounded px-1.5 py-0.5 font-medium">receipt</span>{" "}
          or <span className="bg-muted rounded px-1.5 py-0.5 font-medium">order confirmation</span>
        </p>
        <p className="mt-2 flex items-center gap-1.5 text-sm">
          <span className="text-muted-foreground">File in</span>
          <FolderClosed className="text-primary size-4" />
          <span className="font-medium">Receipts</span>
        </p>
      </div>
    </Stage>
  );
}

function FindPicture() {
  const tree: Array<[string, number, number]> = [
    ["Clients", 0, 18],
    ["Northwind", 1, 7],
    ["Harbor Studio", 1, 11],
    ["Receipts", 0, 42],
    ["Travel", 0, 6],
    ["Newsletters", 0, 31],
  ];
  return (
    <Stage>
      <div className="bg-card border-border shadow-card overflow-hidden rounded-xl border">
        <div className="border-border flex items-center gap-2 border-b px-4 py-2.5 text-sm font-medium">
          <Inbox className="size-4" /> Inbox
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">4</span>
        </div>
        <ul className="p-2">
          {tree.map(([name, depth, count]) => (
            <li
              key={name}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"
              style={{ paddingLeft: `${0.5 + depth * 1.25}rem` }}
            >
              <FolderClosed className="text-primary size-4 shrink-0" />
              {name}
              <span className="text-muted-foreground ml-auto text-xs tabular-nums">{count}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-muted-foreground mt-3 text-center text-xs">Example folders</p>
    </Stage>
  );
}

function ControlPicture() {
  return (
    <Stage>
      <div className="space-y-3">
        <div className="bg-card border-border shadow-card rounded-xl border p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="truncate text-sm font-medium">Harbor Studio</p>
            <span className="bg-accent text-accent-foreground shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium">
              → Clients / Harbor Studio
            </span>
          </div>
          <p className="text-muted-foreground mt-0.5 truncate text-sm">Revised brief for October</p>
          <p className="text-muted-foreground mt-2 text-xs italic">
            Why: the sender&apos;s domain belongs to a client folder you approved.
          </p>
          <div className="mt-3 flex gap-2">
            <span className="border-border inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium">
              <Undo2 className="size-3.5" /> Undo
            </span>
          </div>
        </div>
        <div className="border-border flex items-center gap-3 rounded-xl border border-dashed px-4 py-3">
          <FolderClosed className="text-primary size-4 shrink-0" />
          <p className="text-sm">
            <span className="font-medium">Review</span>
            <span className="text-muted-foreground"> · 2 messages waiting for you</span>
          </p>
        </div>
      </div>
    </Stage>
  );
}
