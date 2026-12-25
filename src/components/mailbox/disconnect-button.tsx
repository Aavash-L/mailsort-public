"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";

/**
 * Disconnecting, on the page where someone actually looks for it.
 *
 * It already existed under Settings → Data, which is where you go to delete
 * everything — not where you go when you are looking at one mailbox and want
 * it gone. Two clicks, because it destroys the stored credentials and is not
 * something to trigger by brushing past a button.
 */
export function DisconnectButton({
  mailboxId,
  emailAddress,
}: {
  mailboxId: string;
  emailAddress: string;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/disconnect`, {
        method: "POST",
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      toast.success("Mailbox disconnected.");
      router.push("/app");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirming(true)}>
        Disconnect this mailbox
      </Button>
    );
  }

  return (
    <div className="space-y-2">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-muted-foreground text-sm text-pretty">
        Disconnect {emailAddress}? Sorting stops and the stored permission is
        destroyed. <span className="text-foreground">No mail is deleted</span>,
        and anything already filed stays where it is.
      </p>
      <div className="flex gap-2">
        <Button variant="destructive" size="sm" onClick={disconnect} disabled={busy}>
          {busy ? "Disconnecting…" : "Yes, disconnect"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setConfirming(false)}
          disabled={busy}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
