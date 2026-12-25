"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { BackfillProgress } from "@/lib/sorting/backfill";

const POLL_MS = 2500;

export function BackfillProgressCard({
  mailboxId,
  initial,
}: {
  mailboxId: string;
  initial: BackfillProgress | null;
}) {
  const router = useRouter();
  const [progress, setProgress] = useState(initial);
  const [busy, setBusy] = useState(false);

  const running =
    progress?.status === "running" || progress?.status === "queued";

  const refresh = useCallback(async () => {
    const response = await fetch(`/api/mailbox/${mailboxId}/backfill`);
    if (!response.ok) return;
    const json = (await response.json()) as { backfill: BackfillProgress | null };
    setProgress(json.backfill);
    return json.backfill;
  }, [mailboxId]);

  // Only poll while there is something to watch; a finished backfill should
  // not keep a tab making requests forever.
  useEffect(() => {
    if (!running) return;
    let ticks = 0;

    const timer = setInterval(() => {
      void refresh().then((next) => {
        ticks++;
        // The activity feed and folder counts are server-rendered, so they
        // stay frozen at "nothing filed yet" while a backfill is visibly
        // filing mail unless the route is refreshed as it goes. Every few
        // ticks rather than every tick: a refresh re-runs the page query.
        if (next?.status === "completed" || ticks % 4 === 0) router.refresh();
      });
    }, POLL_MS);

    return () => clearInterval(timer);
  }, [running, refresh, router]);

  async function act(action: "pause" | "resume" | "cancel") {
    setBusy(true);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/backfill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (response.ok) {
        const json = (await response.json()) as { backfill: BackfillProgress };
        setProgress(json.backfill);
      }
    } finally {
      setBusy(false);
    }
  }

  if (!progress) return null;

  if (progress.status === "completed") {
    return (
      <Card size="sm" className="shadow-none">
        <CardHeader className="flex-row items-center gap-3 space-y-0">
          <Check className="size-4 shrink-0" />
          <div>
            <CardTitle className="text-base">
              Caught up on the last {progress.windowDays} days
            </CardTitle>
            <CardDescription>
              {summarise(progress)} Anything older was left alone.
            </CardDescription>
          </div>
        </CardHeader>
      </Card>
    );
  }

  if (progress.status === "cancelled") return null;

  return (
    <Card size="sm" className="shadow-none">
      <CardHeader>
        <CardTitle className="text-base">
          {progress.status === "paused"
            ? "Catch-up paused"
            : `Catching up on the last ${progress.windowDays} days`}
        </CardTitle>
        <CardDescription>
          {progress.error ??
            "Newest mail first. Nothing older than the window is touched."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Progress value={progress.percent} />
          <div className="text-muted-foreground flex justify-between text-xs tabular-nums">
            <span>
              {progress.processed}
              {progress.totalEstimated > progress.processed
                ? ` of about ${progress.totalEstimated}`
                : ""}{" "}
              processed
            </span>
            <span>{progress.percent}%</span>
          </div>
        </div>

        <p className="text-muted-foreground text-sm">{summarise(progress)}</p>

        <div className="flex gap-2">
          {progress.status === "paused" ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("resume")}>
              <Play />
              Resume
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("pause")}>
              <Pause />
              Pause
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => act("cancel")}>
            Stop
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function summarise(progress: BackfillProgress): string {
  const parts = [`${progress.sorted} filed`];
  if (progress.needsReview > 0) parts.push(`${progress.needsReview} to review`);
  if (progress.skipped > 0) parts.push(`${progress.skipped} left alone`);
  if (progress.failed > 0) parts.push(`${progress.failed} failed`);
  return `${parts.join(", ")}.`;
}
