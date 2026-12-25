import { cn } from "@/lib/utils";

/** The padded content column every signed-in page sits in. */
export function AppPage({
  children,
  className,
  width = "wide",
}: {
  children: React.ReactNode;
  className?: string;
  /** Wide for lists and tables; narrow for single forms. */
  width?: "wide" | "narrow";
}) {
  return (
    <main
      className={cn(
        // Extra room at the bottom so the Ask Mailsort button never covers content.
        "mx-auto w-full px-4 pt-6 pb-24 sm:px-6 lg:px-8 lg:pt-8",
        width === "wide" ? "max-w-[76rem]" : "max-w-3xl",
        className,
      )}
    >
      {children}
    </main>
  );
}

/** Title, one line of context, and the page's actions on the right. */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  eyebrow?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between lg:mb-8",
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow ? <div className="mb-2">{eyebrow}</div> : null}
        <h1 className="text-2xl leading-tight font-semibold tracking-[-0.02em] break-words lg:text-[1.875rem]">
          {title}
        </h1>
        {description ? (
          <div className="text-muted-foreground mt-1 text-[0.9375rem] text-pretty">
            {description}
          </div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}

/** A titled group inside a page: a heading row, then content. */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  id,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section aria-labelledby={id} className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={id} className="text-base font-semibold tracking-tight">
            {title}
          </h2>
          {description ? (
            <p className="text-muted-foreground mt-0.5 text-sm text-pretty">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A plain bordered surface, for groups that need one. */
export function Panel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("bg-card border-border rounded-xl border", className)}>
      {children}
    </div>
  );
}

type Tone = "active" | "attention" | "neutral" | "danger";

const TONES: Record<Tone, { pill: string; dot: string }> = {
  active: { pill: "bg-accent text-accent-foreground", dot: "bg-primary" },
  attention: { pill: "bg-attention-soft text-attention-foreground", dot: "bg-attention-dot" },
  neutral: { pill: "bg-muted text-muted-foreground", dot: "bg-neutral-dot" },
  danger: { pill: "bg-danger-soft text-destructive", dot: "bg-destructive" },
};

/** A status in words, with colour as a second cue rather than the only one. */
export function StatusPill({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap",
        TONES[tone].pill,
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", TONES[tone].dot)} />
      {children}
    </span>
  );
}
