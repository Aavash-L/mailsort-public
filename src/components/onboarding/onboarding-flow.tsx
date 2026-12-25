"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, LifeBuoy, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { ChatPanel } from "./chat-panel";
import { PlanPreview } from "./plan-preview";
import type { SessionView } from "@/lib/onboarding/session";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/**
 * The choice between their folders and a proposed structure, offered after
 * the fact rather than as a question up front: it is easier to judge a plan
 * you can see than one you are asked to imagine.
 */
function ModeSwitch({
  keeping,
  busy,
  onSwitch,
}: {
  keeping: boolean;
  busy: boolean;
  onSwitch: (mode: "adopt" | "propose") => void;
}) {
  return (
    <p className="text-muted-foreground mt-4 text-xs text-pretty">
      {keeping
        ? "These are the folders already in your mailbox, kept as they are."
        : "This is a structure suggested from your recent mail."}{" "}
      <button
        type="button"
        disabled={busy}
        onClick={() => onSwitch(keeping ? "propose" : "adopt")}
        className="text-foreground underline underline-offset-4 disabled:opacity-50"
      >
        {keeping ? "Suggest a new structure instead" : "Use my existing folders instead"}
      </button>
    </p>
  );
}

export function OnboardingFlow({ initial }: { initial: SessionView }) {
  const router = useRouter();
  const [session, setSession] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(initial.error);
  const [confirming, startConfirm] = useTransition();
  // A new mailbox starts with sort-as-it-arrives. Saved before approval so the
  // catch-up that approval starts already respects it.
  const [afterRead, setAfterRead] = useState(false);

  const mailboxId = session.mailbox.id;
  // Only scan when there is no plan *and* we have not already tried and
  // failed; retrying automatically would hammer a provider that just said no.
  const needsScan = !session.plan && session.status !== "failed";
  // Without a plan there is nothing to chat about or approve. Falling through
  // to the main layout renders an empty shell and a summary line reading
  // "undefined messages from the last undefined days".
  const hasNothingToShow = !session.plan;

  const post = useCallback(
    async (path: string, body?: unknown) => {
      setError(null);
      setPending(true);
      try {
        const response = await fetch(`/api/onboarding/${mailboxId}/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
        const json = await response.json();
        if (!response.ok) throw new Error(json.error ?? "Something went wrong");
        return json as SessionView;
      } finally {
        setPending(false);
      }
    },
    [mailboxId],
  );

  // Kick the scan off as soon as the page is open — there is nothing useful to
  // look at until it has run, so making the user press a button is just a wait
  // with extra steps.
  useEffect(() => {
    if (!needsScan || pending) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await post("scan");
        if (!cancelled) setSession(next);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Scan failed");
      }
    })();
    return () => {
      cancelled = true;
    };
    // Runs once per mailbox; `pending` intentionally excluded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mailboxId]);

  /**
   * Switching between keeping their folders and being offered a new
   * structure. Re-runs the scan with the choice made explicitly, so the
   * person is never stuck with the default we guessed.
   */
  async function rescan(mode: "adopt" | "propose") {
    try {
      setSession(await post("scan", { mode }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not redo that");
    }
  }

  async function retryScan() {
    try {
      setSession(await post("scan"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The scan failed again");
    }
  }

  async function send(message: string) {
    try {
      setSession(await post("chat", { message }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not apply that change");
    }
  }

  function confirm() {
    startConfirm(async () => {
      setError(null);
      try {
        if (afterRead) {
          const timing = await fetch(`/api/mailbox/${mailboxId}/timing`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sortAfterRead: true }),
          });
          if (!timing.ok) {
            const json = await timing.json().catch(() => ({}));
            throw new Error(json.error ?? "Could not save when to sort. Nothing was set up.");
          }
        }
        const response = await fetch(`/api/onboarding/${mailboxId}/confirm`, {
          method: "POST",
        });
        const json = await response.json();
        if (!response.ok) throw new Error(json.error ?? "Could not confirm");
        router.push(`/app/mailbox/${mailboxId}`);
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not confirm");
      }
    });
  }

  const blocked = session.problems.some((p) => p.severity === "error");

  if (hasNothingToShow) {
    return (
      <Scanning
        address={session.mailbox.email_address}
        days={session.catchUpDays}
        error={error ?? session.error}
        onRetry={retryScan}
        retrying={pending}
      />
    );
  }

  const days = session.scan?.windowDays ?? session.catchUpDays;

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-10">
      <Stepper current={confirming ? 3 : 2} />

      <header className="mt-8 mb-8 max-w-3xl">
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.025em] text-balance">
          Review your folder plan
        </h1>
        <p className="text-muted-foreground mt-2 text-[0.9375rem] leading-relaxed text-pretty">
          For <span className="text-foreground font-medium break-all">{session.mailbox.email_address}</span>
          {session.scan?.messagesScanned
            ? `, based on ${session.scan.messagesScanned} message${
                session.scan.messagesScanned === 1 ? "" : "s"
              } from the last ${session.scan.windowDays} days${
                session.scan.truncated ? " (a sample)" : ""
              }`
            : null}
          .{" "}
          <span className="text-foreground font-medium">Nothing moves until you approve it.</span>
        </p>
      </header>

      {error ? (
        <Alert variant="destructive" className="mb-6">
          <AlertTitle>That didn&apos;t work</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-8">
        <div className="space-y-6">
          <section className="bg-card border-border shadow-card rounded-2xl border p-5 sm:p-6">
            {session.plan ? (
              <>
                <PlanPreview plan={session.plan} problems={session.problems} />
                <ModeSwitch
                  keeping={session.plan.folders.some((folder) => folder.existing)}
                  busy={pending}
                  onSwitch={rescan}
                />
              </>
            ) : null}
          </section>

          <section
            aria-label="Approve the plan"
            className="bg-card border-primary/30 shadow-card rounded-2xl border p-5 sm:p-6"
          >
            <p className="font-semibold">When you approve</p>
            <fieldset className="mt-3" disabled={confirming}>
              <legend className="text-sm font-medium">When should mail be sorted?</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {[
                  { value: false, label: "As soon as it arrives", hint: "Filed straight away." },
                  { value: true, label: "After I've read it", hint: "Unread mail stays in your inbox until you open it." },
                ].map((option) => (
                  <label
                    key={String(option.value)}
                    className="border-border has-[:checked]:border-primary/60 has-[:checked]:bg-accent/50 has-[:focus-visible]:ring-ring/40 flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors duration-150 has-[:focus-visible]:ring-3"
                  >
                    <input
                      type="radio"
                      name="sort-timing"
                      checked={afterRead === option.value}
                      onChange={() => setAfterRead(option.value)}
                      className="accent-primary mt-0.5 size-4 shrink-0"
                    />
                    <span>
                      <span className="block text-sm font-medium">{option.label}</span>
                      <span className="text-muted-foreground block text-xs">{option.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <ol className="text-muted-foreground mt-4 space-y-1.5 text-sm">
              <li>1. These folders are created in your mailbox.</li>
              <li>
                2.{" "}
                {afterRead
                  ? `Mail from the last ${days} days that you've already read is filed. Unread mail waits until you open it.`
                  : `Mail from the last ${days} days is filed. Older mail is left alone.`}
              </li>
              <li>
                3.{" "}
                {afterRead
                  ? "From then on, mail is filed once you've read it. You can change this, pause or undo any time."
                  : "New mail is sorted as it arrives. You can change this, pause or undo any time."}
              </li>
            </ol>
            <Button
              size="lg"
              className="mt-5 w-full"
              onClick={confirm}
              disabled={confirming || pending || blocked || !session.plan}
            >
              <Check data-icon="inline-start" />
              {confirming ? "Setting up your folders…" : "Approve plan and start sorting"}
            </Button>
            {blocked ? (
              <p className="text-destructive mt-2 text-sm text-pretty">
                Fix the problem shown in the plan first &mdash; ask for the change
                in the chat.
              </p>
            ) : null}
          </section>
        </div>

        <section
          aria-label="Adjust the plan"
          className="bg-card border-border shadow-card flex min-h-[28rem] flex-col rounded-2xl border p-5 sm:p-6 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)]"
        >
          <p className="font-semibold">Adjust it in plain English</p>
          <p className="text-muted-foreground mt-1 mb-4 text-sm text-pretty">
            Rename, merge, split or drop folders. The plan updates as you go.
          </p>
          <div className="flex min-h-0 flex-1 flex-col">
            <ChatPanel
              messages={session.messages}
              pending={pending}
              disabled={confirming}
              folders={(session.plan?.folders ?? []).map((f) => f.path)}
              onSend={send}
            />
          </div>
        </section>
      </div>
    </div>
  );
}

const STEPS = ["Connected", "Scanning", "Review plan", "Approve", "Sorting"];

/** Where setup is, so scanning, reviewing and approving never blur together. */
function Stepper({ current }: { current: number }) {
  return (
    <ol aria-label="Setup progress" className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
      {STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={label}
            aria-current={active ? "step" : undefined}
            className="flex items-center gap-2"
          >
            <span
              className={cn(
                "grid size-6 place-items-center rounded-full border text-xs font-semibold tabular-nums",
                done && "border-primary/40 text-primary",
                active && "border-primary bg-primary text-primary-foreground",
                !done && !active && "border-border text-muted-foreground",
              )}
            >
              {done ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className={cn(active ? "text-foreground font-medium" : "text-muted-foreground")}>
              {label}
            </span>
            {i < STEPS.length - 1 ? (
              <span aria-hidden="true" className="bg-border mx-1 hidden h-px w-8 sm:block" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function Scanning({
  address,
  days,
  error,
  onRetry,
  retrying,
}: {
  address: string;
  days: number;
  error: string | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-8 sm:px-8 sm:py-10">
      <Stepper current={1} />

      {error ? (
        <div className="mt-10 space-y-6">
          <div>
            <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.025em]">
              The scan didn&apos;t finish
            </h1>
            <p className="text-muted-foreground mt-2 text-[0.9375rem] text-pretty">
              Nothing in {address} was changed. Scanning again is safe.
            </p>
          </div>
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
          <div className="flex flex-wrap gap-3">
            <Button size="lg" onClick={onRetry} disabled={retrying}>
              <RefreshCw data-icon="inline-start" className={cn(retrying && "animate-spin")} />
              {retrying ? "Scanning…" : "Try again"}
            </Button>
            <Button size="lg" variant="outline" nativeButton={false} render={<Link href="/app" />}>
              <ArrowLeft data-icon="inline-start" />
              Back to mailboxes
            </Button>
          </div>
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <LifeBuoy className="size-4 shrink-0" />
            <span>
              Keeps failing? Write to{" "}
              <a href={`mailto:${BRAND.supportEmail}`} className="text-foreground underline underline-offset-4">
                {BRAND.supportEmail}
              </a>
              .
            </span>
          </p>
        </div>
      ) : (
        <div className="mt-10 space-y-8" aria-busy="true">
          <div>
            <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.025em] text-balance">
              Looking at your last {days} days
            </h1>
            <p className="text-muted-foreground mt-2 text-[0.9375rem] leading-relaxed text-pretty">
              Reading senders, subjects and dates in{" "}
              <span className="text-foreground font-medium break-all">{address}</span>{" "}
              to suggest folders. Message contents aren&apos;t read here, and
              nothing is being moved.
            </p>
          </div>
          <div className="bg-card border-border shadow-card rounded-2xl border p-2" aria-hidden="true">
            {[0.7, 0.5, 0.62, 0.45].map((w, i) => (
              <div key={i} className="border-border/70 flex items-center gap-3 border-b px-3 py-3 last:border-0">
                <Skeleton className="size-8 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3 w-1/3" />
                  <Skeleton className="h-3" style={{ width: `${w * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
          <p className="sr-only" role="status">
            Scanning your mailbox. Nothing is being moved.
          </p>
        </div>
      )}
    </div>
  );
}
