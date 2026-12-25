"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Ellipsis, Inbox, Pause, Play, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSortingToggle } from "./sorting-toggle";

/**
 * "Add mailbox" in the page header. The provider buttons are rendered on the
 * server (they know which providers are configured) and passed in.
 */
export function AddMailboxDialog({
  canAdd,
  verified,
  capacity,
  children,
}: {
  canAdd: boolean;
  verified: boolean;
  capacity: string | null;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button size="lg" onClick={() => setOpen(true)}>
        <Plus data-icon="inline-start" />
        Add mailbox
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-5 p-6 duration-200 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">Add a mailbox</DialogTitle>
            <DialogDescription className="text-pretty">
              {!verified
                ? "Confirm your email address first. Connecting a mailbox needs it."
                : !canAdd
                  ? `You've connected every mailbox your plan covers${capacity ? ` (${capacity})` : ""}.`
                  : "Mailsort suggests folders from recent senders and subjects. Nothing moves until you approve the plan."}
            </DialogDescription>
          </DialogHeader>

          {!verified ? (
            <Button size="lg" nativeButton={false} render={<Link href="/verify" />}>
              Enter your code
            </Button>
          ) : !canAdd ? (
            <Button size="lg" nativeButton={false} render={<Link href="/app/settings/billing" />}>
              Compare plans
            </Button>
          ) : (
            <>
              {children}
              {capacity ? (
                <p className="text-muted-foreground text-xs">{capacity}</p>
              ) : null}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The quiet "more" menu on a mailbox row. Every item is an explicit act. */
export function MailboxRowMenu({
  mailboxId,
  address,
  sortEnabled,
  canToggle,
  reconnectHref,
  openHref,
  reviewHref,
}: {
  mailboxId: string;
  address: string;
  sortEnabled: boolean;
  canToggle: boolean;
  reconnectHref: string | null;
  openHref: string;
  reviewHref: string | null;
}) {
  const { toggle, busy } = useSortingToggle(mailboxId, sortEnabled);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`More actions for ${address}`}
            disabled={busy}
          >
            <Ellipsis />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem render={<Link href={openHref} />}>
          <ArrowUpRight className="size-4" />
          Open mailbox
        </DropdownMenuItem>
        {reviewHref ? (
          <DropdownMenuItem render={<Link href={reviewHref} />}>
            <Inbox className="size-4" />
            Open Review
          </DropdownMenuItem>
        ) : null}
        {reconnectHref ? (
          <DropdownMenuItem render={<Link href={reconnectHref} prefetch={false} />}>
            <RefreshCw className="size-4" />
            Reconnect
          </DropdownMenuItem>
        ) : null}
        {canToggle ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void toggle()}>
              {sortEnabled ? <Pause className="size-4" /> : <Play className="size-4" />}
              {sortEnabled ? "Pause sorting" : "Resume sorting"}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
