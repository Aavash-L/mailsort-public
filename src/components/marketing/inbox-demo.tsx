"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  FolderClosed,
  Inbox,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The homepage demonstration: a pretend inbox, a plain-English instruction,
 * proposed folders, and mail that moves only after the visitor approves.
 *
 * Every message here is fictional and nothing talks to a server. The order of
 * events is the product's real order — describe, propose, approve, file — and
 * the demo refuses to move anything before the approval click, because the
 * real thing refuses too.
 */

type FolderName = "Finance" | "Reading" | "Review";
type Phase = "inbox" | "proposed" | "sorting" | "sorted";
type RowState = "inbox" | "leaving" | "filed";

interface DemoMessage {
  id: string;
  from: string;
  subject: string;
  time: string;
  to: FolderName | null;
}

const INSTRUCTION = "Put invoices in Finance and newsletters in Reading.";

const MESSAGES: DemoMessage[] = [
  { id: "m1", from: "Northwind Energy", subject: "Your September invoice is ready", time: "9:41", to: "Finance" },
  { id: "m2", from: "The Weekly Sift", subject: "Five good reads for a slow Sunday", time: "8:15", to: "Reading" },
  { id: "m3", from: "Maya Chen", subject: "Dinner on Friday?", time: "7:58", to: null },
  { id: "m4", from: "Ledgerly", subject: "Invoice #4821, due October 30", time: "Yesterday", to: "Finance" },
  { id: "m5", from: "Field Notes Digest", subject: "Issue 112: Slow software", time: "Yesterday", to: "Reading" },
  { id: "m6", from: "Harbor Studio", subject: "Invoice for August retainer", time: "Mon", to: "Finance" },
];

const FOLDERS: Array<{ name: FolderName; hint: string }> = [
  { name: "Finance", hint: "Invoices and bills" },
  { name: "Reading", hint: "Newsletters" },
  { name: "Review", hint: "Anything uncertain" },
];

const MOVING = MESSAGES.filter((m) => m.to !== null);
const STAGGER_MS = 110;
const LEAVE_MS = 380;

const STEPS: Array<{ label: string; phases: Phase[] }> = [
  { label: "You describe it", phases: ["inbox"] },
  { label: "Folders are proposed", phases: ["proposed"] },
  { label: "You approve", phases: ["sorting"] },
  { label: "Mail is filed", phases: ["sorted"] },
];

const ANNOUNCE: Record<Phase, string> = {
  inbox: "Example inbox with six unsorted messages.",
  proposed:
    "Three folders proposed: Finance, Reading and Review. Nothing has moved yet.",
  sorting: "Approved. Filing five example messages.",
  sorted:
    "Done. Three messages in Finance, two in Reading, one left in the inbox.",
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function InboxDemo({ className }: { className?: string }) {
  const [phase, setPhase] = useState<Phase>("inbox");
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const timers = useRef<number[]>([]);
  const visible = useRef(false);
  const autoPlayed = useRef(false);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };

  useEffect(() => clearTimers, []);

  const propose = useCallback(() => {
    setPhase((p) => (p === "inbox" ? "proposed" : p));
  }, []);

  // Proposes on its own once the demo is actually on screen, and never while
  // it is scrolled away. Reduced motion waits for a click instead.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !("IntersectionObserver" in window)) return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible.current = !!entry?.isIntersecting;
        if (timer) window.clearTimeout(timer);
        if (!visible.current || autoPlayed.current || prefersReducedMotion()) return;
        timer = window.setTimeout(() => {
          autoPlayed.current = true;
          propose();
        }, 1100);
      },
      { threshold: 0.45 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [propose]);

  function approve() {
    if (phase !== "proposed") return;
    clearTimers();
    setPhase("sorting");
    const instant = prefersReducedMotion();
    MOVING.forEach((message, i) => {
      const start = instant ? 0 : 250 + i * STAGGER_MS;
      later(() => setRows((r) => ({ ...r, [message.id]: "leaving" })), start);
      later(
        () => setRows((r) => ({ ...r, [message.id]: "filed" })),
        instant ? 0 : start + LEAVE_MS,
      );
    });
    const done = instant ? 0 : 250 + (MOVING.length - 1) * STAGGER_MS + LEAVE_MS + 80;
    later(() => setPhase("sorted"), done);
  }

  function replay() {
    clearTimers();
    setRows({});
    setPhase("inbox");
    if (!prefersReducedMotion()) later(propose, 700);
  }

  // FLIP: rows that stay slide up into the gap instead of jumping.
  const positions = useRef(new Map<string, number>());
  const visibleIds = MESSAGES.filter((m) => rows[m.id] !== "filed")
    .map((m) => m.id)
    .join(",");
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const next = new Map<string, number>();
    list.querySelectorAll<HTMLElement>("[data-row]").forEach((el) => {
      const id = el.dataset.row!;
      const top = el.offsetTop;
      next.set(id, top);
      const before = positions.current.get(id);
      if (before === undefined || before === top || prefersReducedMotion()) return;
      el.animate(
        [{ transform: `translateY(${before - top}px)` }, { transform: "none" }],
        { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    });
    positions.current = next;
  }, [visibleIds]);

  const filedIn = (folder: FolderName) =>
    MESSAGES.filter((m) => m.to === folder && rows[m.id] === "filed").length;
  const inboxCount = MESSAGES.filter((m) => rows[m.id] !== "filed").length;
  const showFolders = phase !== "inbox";
  const approved = phase === "sorting" || phase === "sorted";

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <div
        className="bg-card border-border shadow-lift overflow-hidden rounded-2xl border"
        role="group"
        aria-label="Interactive demo: an example inbox with fictional messages"
      >
        {/* Title bar */}
        <div className="border-border flex items-center gap-3 border-b px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="bg-accent text-accent-foreground shrink-0 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap">
              Interactive demo
            </span>
            <span className="text-muted-foreground truncate text-xs">
              Example inbox &middot; fictional messages
            </span>
          </div>
        </div>

        {/* The instruction, already written: nobody should wait for typing. */}
        <div className="border-border bg-background/60 flex items-start gap-3 border-b px-4 py-3.5">
          <span className="bg-primary text-primary-foreground mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold">
            You
          </span>
          <p className="text-[0.9375rem] leading-snug text-pretty">
            &ldquo;{INSTRUCTION}&rdquo;
          </p>
        </div>

        <div className="grid sm:grid-cols-[11.5rem_minmax(0,1fr)]">
          {/* Folders */}
          <div className="border-border flex flex-wrap gap-1.5 border-b p-3 sm:flex-col sm:flex-nowrap sm:gap-0.5 sm:border-r sm:border-b-0">
            <FolderRow
              icon={<Inbox className="size-4" />}
              name="Inbox"
              count={inboxCount}
              active
            />
            {showFolders && !approved ? (
              <p className="text-primary hidden px-2 pt-2 pb-1 text-[10px] font-semibold tracking-wide uppercase sm:block">
                Proposed
              </p>
            ) : null}
            {showFolders
              ? FOLDERS.map((folder, i) => (
                  <div
                    key={folder.name}
                    className="ms-fade-in"
                    style={{ "--stagger": i + 1 } as React.CSSProperties}
                  >
                    <FolderRow
                      icon={<FolderClosed className="size-4" />}
                      name={folder.name}
                      hint={approved ? undefined : folder.hint}
                      count={approved ? filedIn(folder.name) : null}
                      proposed={!approved}
                    />
                  </div>
                ))
              : (
                  <p className="text-muted-foreground hidden px-2 pt-3 text-xs text-pretty sm:block">
                    Your folders will appear here.
                  </p>
                )}
          </div>

          {/* Messages */}
          <div className="min-h-[22.5rem]">
            <ul ref={listRef} className="relative" aria-label="Example messages">
              {MESSAGES.map((message) =>
                rows[message.id] === "filed" ? null : (
                  <li
                    key={message.id}
                    data-row={message.id}
                    data-state={rows[message.id] ?? "inbox"}
                    className="border-border/70 flex items-center gap-3 border-b px-4 py-3 transition-[opacity,transform] duration-[380ms] ease-calm last:border-b-0 data-[state=leaving]:-translate-y-2 data-[state=leaving]:opacity-0 sm:data-[state=leaving]:translate-y-0 sm:data-[state=leaving]:-translate-x-5"
                  >
                    <span
                      aria-hidden="true"
                      className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-full text-xs font-medium"
                    >
                      {message.from
                        .split(" ")
                        .map((w) => w[0])
                        .slice(0, 2)
                        .join("")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="truncate text-sm font-medium">{message.from}</p>
                        <p className="text-muted-foreground shrink-0 text-xs tabular-nums">
                          {message.time}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-muted-foreground truncate text-sm">
                          {message.subject}
                        </p>
                        {phase !== "inbox" ? (
                          <span
                            className={cn(
                              "ms-fade-in shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
                              message.to
                                ? "border-primary/25 bg-accent text-accent-foreground border-dashed"
                                : "border-border text-muted-foreground",
                            )}
                          >
                            {message.to ? `→ ${message.to}` : "Stays"}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </li>
                ),
              )}
            </ul>

            {phase === "sorted" ? (
              <div className="ms-fade-in text-muted-foreground flex items-center gap-2 px-4 py-4 text-sm">
                <Check className="text-primary size-4" />
                Five filed. What&apos;s left is mail from a person.
              </div>
            ) : null}
          </div>
        </div>

        {/* Action bar: exactly one thing to do at each step. */}
        <div className="border-border bg-background/60 flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
          <p className="text-muted-foreground text-sm">
            {phase === "inbox" && "Six messages, unsorted."}
            {phase === "proposed" && (
              <>
                <span className="text-foreground font-medium">Nothing has moved yet.</span>{" "}
                Review the plan first.
              </>
            )}
            {phase === "sorting" && "Approved. Filing…"}
            {phase === "sorted" && "Sorted into the folders you approved."}
          </p>
          {phase === "inbox" ? (
            <Button variant="outline" onClick={propose}>
              <Sparkles data-icon="inline-start" />
              Suggest folders
            </Button>
          ) : phase === "proposed" ? (
            <Button onClick={approve} className="ms-fade-in">
              <Check data-icon="inline-start" />
              Approve demo plan
            </Button>
          ) : phase === "sorted" ? (
            <Button variant="outline" onClick={replay}>
              <RotateCcw data-icon="inline-start" />
              Replay
            </Button>
          ) : (
            <Button disabled>
              <Check data-icon="inline-start" />
              Approved
            </Button>
          )}
        </div>

        <p className="sr-only" aria-live="polite">
          {ANNOUNCE[phase]}
        </p>
      </div>

      {/* The same story in words: readable without JavaScript or motion. */}
      <ol className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4" aria-label="Demo steps">
        {STEPS.map((step, i) => {
          const current = step.phases.includes(phase);
          const done = STEPS.findIndex((s) => s.phases.includes(phase)) > i;
          return (
            <li
              key={step.label}
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 text-xs transition-colors duration-200",
                current ? "text-foreground font-medium" : "text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full border text-[10px] tabular-nums transition-colors duration-200",
                  current && "border-primary bg-primary text-primary-foreground",
                  done && "border-primary/40 text-primary",
                  !current && !done && "border-border",
                )}
              >
                {done ? <Check className="size-3" /> : i + 1}
              </span>
              {step.label}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function FolderRow({
  icon,
  name,
  hint,
  count,
  active,
  proposed,
}: {
  icon: React.ReactNode;
  name: string;
  hint?: string;
  count: number | null;
  active?: boolean;
  proposed?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors duration-200",
        active && "bg-muted font-medium",
        proposed && "border-primary/30 border border-dashed",
        !active && !proposed && "border border-transparent",
      )}
    >
      <span className={cn(active ? "text-foreground" : "text-primary")}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {hint ? (
          <span className="text-muted-foreground hidden truncate text-[11px] sm:block">
            {hint}
          </span>
        ) : null}
      </span>
      {count !== null ? (
        <span
          key={count}
          className={cn(
            "min-w-5 rounded-md px-1 text-center text-xs tabular-nums",
            active ? "text-muted-foreground" : "bg-accent text-accent-foreground ms-count",
          )}
        >
          {count}
        </span>
      ) : null}
    </div>
  );
}
