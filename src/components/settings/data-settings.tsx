"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { postJson } from "@/lib/post-json";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AppPage, PageHeader } from "@/components/app-shell/page";
import type { Mailbox } from "@/lib/db/types";

export function DataSettings({
  email,
  mailboxes,
}: {
  email: string;
  mailboxes: Mailbox[];
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect(mailboxId: string) {
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/mailbox/${mailboxId}/disconnect`);
      toast.success("Mailbox disconnected.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't disconnect that mailbox.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteEverything() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: confirm.trim() }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      // refresh() as well as replace(): the router cache still holds pages
      // rendered for an account that no longer exists.
      router.replace("/");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <AppPage width="narrow">
      <PageHeader title="Data and privacy" description={email} />

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">What we store</CardTitle>
            <CardDescription>
              Senders, subjects, dates, folder names, and the reason for each
              decision. Never the contents of a message, never an attachment.
              Your access tokens are encrypted and readable only by the server.
            </CardDescription>
          </CardHeader>
        </Card>

        {mailboxes.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Connected mailboxes</CardTitle>
              <CardDescription>
                Disconnecting destroys the stored tokens and stops all sorting.
                Mail already filed stays where it is — nothing is moved back or
                deleted.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul>
                {mailboxes.map((mailbox) => (
                  <li
                    key={mailbox.id}
                    className="border-border/60 flex items-center justify-between border-b py-2 text-sm last:border-0"
                  >
                    <span className="truncate">{mailbox.email_address}</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => disconnect(mailbox.id)}
                    >
                      Disconnect
                    </Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}

        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="text-base">Delete everything</CardTitle>
            <CardDescription>
              Removes every mailbox, every folder record, every decision, every
              rule, and your login. Your actual email is untouched — folders we
              created stay in your mailbox, and you can delete them yourself.
              This cannot be undone.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Couldn&apos;t delete</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}

            <label className="text-muted-foreground block text-sm" htmlFor="confirm">
              Type <span className="font-mono">{email}</span> to confirm
            </label>
            <Input
              id="confirm"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              placeholder={email}
              disabled={busy}
              autoComplete="off"
            />
            <Button
              variant="destructive"
              disabled={busy || confirm.trim().toLowerCase() !== email.toLowerCase()}
              onClick={deleteEverything}
            >
              {busy ? "Deleting…" : "Delete everything"}
            </Button>
          </CardContent>
        </Card>
      </div>
    </AppPage>
  );
}
