"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { postJson } from "@/lib/post-json";
import { Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { EmailDecision } from "@/lib/db/types";

/**
 * How far back a revert can reach.
 *
 * "Everything from today" was the only option, and it is the wrong unit when
 * something has gone wrong: a run that starts in the evening and carries on
 * past midnight is not one day, and reverting "today" left half of it in
 * place. These are offered as plain spans because somebody reaching for this
 * knows roughly when it started, not which calendar day it was.
 */
const RANGES = [
  { label: "The last hour", body: { scope: "hours", hours: 1 } },
  { label: "The last 6 hours", body: { scope: "hours", hours: 6 } },
  { label: "Today", body: { scope: "today" } },
  { label: "The last 2 days", body: { scope: "hours", hours: 48 } },
  { label: "The last 7 days", body: { scope: "hours", hours: 168 } },
] as const;

/**
 * What moved, where it went, and why. Every row is undoable, because the
 * whole proposition is "let it file your mail" and that is only reasonable
 * if taking it back is one click.
 */
export function ActivityFeed({
  mailboxId,
  decisions,
}: {
  mailboxId: string;
  decisions: EmailDecision[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function undo(body: Record<string, unknown>, key: string) {
    setBusy(key);
    try {
      const result = (await postJson(`/api/mailbox/${mailboxId}/undo`, body)) as {
        undone?: number;
      };
      setOpen(false);
      // The count matters here: somebody reverting a bad run needs to know
      // whether it caught everything, not just that something happened.
      toast.success(
        typeof result?.undone === "number"
          ? `Moved ${result.undone} message${result.undone === 1 ? "" : "s"} back.`
          : "Moved back to where it was.",
      );
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't undo that.");
    } finally {
      setBusy(null);
    }
  }

  if (decisions.length === 0) {
    return (
      <p className="border-border text-muted-foreground rounded-xl border border-dashed px-4 py-6 text-center text-sm text-pretty">
        Nothing filed yet. New mail is sorted as it arrives.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {/*
        * Deliberately prominent. This is the control somebody reaches for
        * when sorting has just done something they did not want, and it used
        * to be a grey ghost button tucked into a corner — the least visible
        * thing on the page at the exact moment it mattered most.
        */}
      <div className="border-border bg-card flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-medium">Put mail back</p>
          <p className="text-muted-foreground text-xs text-pretty">
            Moves messages back where they came from. Nothing is deleted.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          disabled={busy !== null}
          onClick={() => setOpen(true)}
        >
          <Undo2 />
          Undo recent filing
        </Button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-5 p-6 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              How far back should it go?
            </DialogTitle>
            <DialogDescription className="text-pretty">
              Every message filed in that time moves back to the folder it came
              from. Nothing is deleted, and your folders stay as they are.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-2">
            {RANGES.map((range) => (
              <Button
                key={range.label}
                variant="outline"
                className="justify-start"
                disabled={busy !== null}
                onClick={() => undo({ ...range.body }, range.label)}
              >
                {busy === range.label ? "Putting it back…" : range.label}
              </Button>
            ))}
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy !== null}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ul className="bg-card border-border shadow-card rounded-xl border px-4">
        {decisions.map((decision) => (
          <li
            key={decision.id}
            className="border-border flex items-start justify-between gap-4 border-b py-3 last:border-0"
          >
            <div className="min-w-0 space-y-1">
              <p className="truncate text-sm">
                {decision.subject ?? "(no subject)"}
              </p>
              <p className="text-muted-foreground truncate text-xs">
                {decision.sender_email} &rarr;{" "}
                <span className="font-medium">
                  {decision.to_folder_path ?? "left alone"}
                </span>
              </p>
              <p className="text-muted-foreground text-xs text-pretty">
                {decision.reason}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <SourceBadge decision={decision} />
              {decision.status === "applied" || decision.status === "review" ? (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Undo this"
                  disabled={busy !== null}
                  onClick={() =>
                    undo({ scope: "decision", decisionId: decision.id }, decision.id)
                  }
                >
                  <Undo2 />
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SourceBadge({ decision }: { decision: EmailDecision }) {
  if (decision.status === "undone") {
    return <Badge variant="secondary">undone</Badge>;
  }
  if (decision.status === "review") {
    return <Badge variant="secondary">needs review</Badge>;
  }
  if (decision.status === "failed") {
    return <Badge variant="destructive">failed</Badge>;
  }

  const label =
    decision.source === "rule"
      ? "rule"
      : decision.source === "cache"
        ? "same sender"
        : decision.source === "manual"
          ? "you"
          : `${Math.round((decision.confidence ?? 0) * 100)}%`;

  return (
    <Badge variant="outline" className="tabular-nums">
      {label}
    </Badge>
  );
}
