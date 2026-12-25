"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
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
 * "Sort my inbox now."
 *
 * Without this, the only pass over existing mail happens once, at setup. Make
 * a folder a week later and nothing ever revisits the mail already sitting in
 * the inbox — it was looked at, nothing fitted at the time, and that verdict
 * is permanent. People read that as the product being broken, and they are
 * not wrong.
 *
 * Confirmed rather than instant, because it moves real mail. The dialog says
 * exactly what will move and what will not, including the two things people
 * are most likely to be surprised by: unread mail is filed even on a mailbox
 * that normally waits, and anything older than the window is never touched.
 */
export function ResortButton({
  mailboxId,
  windowDays,
  sortAfterRead,
  disabled,
}: {
  mailboxId: string;
  windowDays: number;
  sortAfterRead: boolean;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function start() {
    setBusy(true);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/resort`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");

      setOpen(false);
      toast.success("Sorting your inbox. This can take a few minutes.");
      router.refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not start the sort",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Sparkles className="size-4" aria-hidden="true" />
        Sort my inbox now
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-5 p-6 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              Sort the mail already in your inbox?
            </DialogTitle>
            <DialogDescription className="text-pretty">
              Mailsort will go through the mail in your inbox from the last{" "}
              {windowDays} days and file it into your folders — including mail
              it looked at before you made them.
            </DialogDescription>
          </DialogHeader>

          <ul className="text-muted-foreground space-y-1.5 text-sm text-pretty">
            <li>
              Mail you&apos;ve already filed yourself stays exactly where you
              put it.
            </li>
            <li>
              Nothing is deleted, and nothing older than {windowDays} days is
              touched.
            </li>
            {sortAfterRead ? (
              <li>
                Unread mail is filed too, just this once — normally this
                mailbox waits until you&apos;ve read it.
              </li>
            ) : null}
            <li>
              It counts towards your sorting allowance, the same as new mail.
            </li>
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
              {busy ? "Starting…" : "Sort my inbox"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
