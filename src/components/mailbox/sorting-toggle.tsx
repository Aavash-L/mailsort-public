"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Pausing and resuming, as one request with one set of messages, so the
 * mailbox page and the mailbox list cannot drift apart. Nothing calls this
 * except an explicit click.
 */
export function useSortingToggle(mailboxId: string, enabled: boolean) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/sorting`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !enabled }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      toast.success(enabled ? "Sorting paused." : "Sorting resumed.");
      router.refresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Something went wrong";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  return { toggle, busy, error };
}

/**
 * The off switch. Someone who cannot stop a thing touching their mailbox does
 * not really trust it, so this sits next to the status rather than buried in
 * settings.
 */
export function SortingToggle({
  mailboxId,
  enabled,
  needsReauth,
}: {
  mailboxId: string;
  enabled: boolean;
  needsReauth: boolean;
}) {
  const { toggle, busy, error } = useSortingToggle(mailboxId, enabled);

  // Resuming cannot work until access is renewed; the reconnect button is
  // the action instead.
  if (needsReauth) return null;

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button variant="outline" disabled={busy} onClick={toggle}>
        {enabled ? <Pause data-icon="inline-start" /> : <Play data-icon="inline-start" />}
        {busy ? (enabled ? "Pausing…" : "Resuming…") : enabled ? "Pause sorting" : "Resume sorting"}
      </Button>
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
    </div>
  );
}
