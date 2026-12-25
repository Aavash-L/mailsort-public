"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Setting a mailbox up again from scratch.
 *
 * The case this exists for: somebody deletes their folders in Gmail, makes
 * new ones by hand, and finds that sorting still follows the plan they
 * approved weeks ago. Before this their only route back was to disconnect
 * and reconnect, which loses the decision history and burns another of the
 * hundred Gmail OAuth slots that never come back.
 *
 * Worded around what it does to their mailbox, which is nothing: the scan
 * reads folders, it does not create or delete them, and no mail moves until
 * a new plan is approved.
 */
export function StartOverButton({
  mailboxId,
  windowDays,
  disabled,
}: {
  mailboxId: string;
  windowDays: number;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/start-over`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");

      setOpen(false);
      router.push(json.next ?? `/app/onboarding/${mailboxId}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not start over",
      );
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="w-full"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Set up again from scratch
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-5 p-6 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              Set this mailbox up again?
            </DialogTitle>
            <DialogDescription className="text-pretty">
              Mailsort will read your folders as they are now and plan again
              from scratch. Useful if you&apos;ve deleted folders, made new
              ones yourself, or the plan you approved no longer matches how
              you work.
            </DialogDescription>
          </DialogHeader>

          <ul className="text-muted-foreground space-y-1.5 text-sm text-pretty">
            <li>
              <span className="text-foreground font-medium">
                Nothing happens to your mailbox yet.
              </span>{" "}
              No folder is created or deleted, and no mail moves until you
              approve the new plan.
            </li>
            <li>
              Once you approve it, Mailsort files the mail from the last{" "}
              {windowDays} days into the new folders — including mail it has
              already looked at.
            </li>
            <li>
              Sorting pauses while you set up, and switches back on when you
              approve.
            </li>
            <li>What it has already filed stays where it is.</li>
          </ul>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button onClick={() => void start()} disabled={busy}>
              {busy ? "Starting…" : "Start over"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
