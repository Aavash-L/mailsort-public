"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * "Sorted" and "out of my inbox" are two different wishes, and plenty of
 * people want the first without the second. Gmail can do both because a label
 * is a tag; Outlook cannot, because a folder is where the message lives. The
 * card says which one you have rather than offering a switch that does
 * nothing.
 */
export function InboxPreference({
  mailboxId,
  provider,
  keepInInbox,
}: {
  mailboxId: string;
  provider: string;
  keepInInbox: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = provider === "gmail";

  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/inbox`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepInInbox: next }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      toast.success("Saved.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card size="sm" className="shadow-none [--card-spacing:--spacing(4)]">
      <CardHeader>
        <CardTitle className="text-base">Your inbox</CardTitle>
        <CardDescription className="text-pretty">
          {supported
            ? "Filing mail and emptying your inbox are separate choices here."
            : "Outlook moves a message into a folder rather than tagging it, so filed mail always leaves the inbox. Nothing is deleted, and you can move anything back."}
        </CardDescription>
      </CardHeader>

      {supported ? (
        <CardContent className="space-y-2">
          <div className="flex items-start justify-between gap-4">
            <Label
              htmlFor="keep-in-inbox"
              className="flex-1 text-sm leading-relaxed font-normal text-pretty"
            >
              Keep sorted mail in my inbox
              <span className="text-muted-foreground block text-xs">
                {keepInInbox
                  ? "Mail gets its label and stays in the inbox. Nothing is archived."
                  : "Mail is labelled and archived out of the inbox, the usual behaviour."}
              </span>
            </Label>
            <Switch
              id="keep-in-inbox"
              checked={keepInInbox}
              disabled={busy}
              onCheckedChange={toggle}
            />
          </div>
          {error ? (
            <p className="text-destructive text-xs text-pretty">{error}</p>
          ) : null}
          <p className="text-muted-foreground text-xs text-pretty">
            This changes mail sorted from now on. Anything already filed stays
            where it is &mdash; use undo on the activity list to bring a message
            back.
          </p>
        </CardContent>
      ) : null}
    </Card>
  );
}
