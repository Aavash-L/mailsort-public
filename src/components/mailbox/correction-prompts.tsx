"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { postJson } from "@/lib/post-json";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { Correction } from "@/lib/db/types";

/**
 * "You moved this — always do that for this sender?" One tap makes it a rule.
 * We never create the rule ourselves: an assistant that silently changes its
 * own behaviour after one drag stops being predictable.
 */
export function CorrectionPrompts({
  mailboxId,
  corrections,
}: {
  mailboxId: string;
  corrections: Correction[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [handled, setHandled] = useState<Set<string>>(new Set());

  const visible = corrections.filter((c) => !handled.has(c.id));
  if (visible.length === 0) return null;

  async function respond(correctionId: string, action: "always" | "dismiss") {
    setBusy(correctionId);
    try {
      await postJson(`/api/mailbox/${mailboxId}/corrections`, {
        correctionId,
        action,
      });
      setHandled((prev) => new Set(prev).add(correctionId));
      if (action === "always") {
        toast.success("Done. Mail from this sender will go there from now on.");
        router.refresh();
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save that.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      {visible.map((correction) => (
        <Alert key={correction.id}>
          <AlertDescription className="space-y-3">
            <p className="text-sm text-pretty">
              You moved a message from{" "}
              <span className="font-medium">{correction.sender_email}</span> out
              of {correction.from_folder_path} into{" "}
              <span className="font-medium">{correction.to_folder_path}</span>.
              Always do that for this sender?
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={busy === correction.id}
                onClick={() => respond(correction.id, "always")}
              >
                Always
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy === correction.id}
                onClick={() => respond(correction.id, "dismiss")}
              >
                Just this once
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
