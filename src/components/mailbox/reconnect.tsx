import Link from "next/link";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { TESTING_TOKEN_DAYS } from "@/lib/env";
import type { Mailbox } from "@/lib/db/types";

/**
 * Reconnecting a mailbox.
 *
 * While the Google app is unverified, refresh tokens die after seven days,
 * so this is not a rare recovery path — it is a weekly chore for every user.
 * It gets a real button, and a warning before the fact rather than an error
 * after it. `loginHint` skips the account chooser, so it is two clicks.
 */
export function reconnectHref(mailbox: Pick<Mailbox, "provider" | "id" | "email_address">) {
  // App-password mailboxes have no OAuth grant to redo; they need a new password.
  if (mailbox.provider === "imap") return `/app/mailbox/${mailbox.id}/app-password`;
  const provider = mailbox.provider === "gmail" ? "google" : "microsoft";
  const params = new URLSearchParams({
    intent: "connect",
    loginHint: mailbox.email_address,
    redirectTo: `/app/mailbox/${mailbox.id}`,
  });
  return `/api/auth/${provider}/start?${params}`;
}

export function ReconnectButton({
  mailbox,
  size = "sm",
}: {
  mailbox: Pick<Mailbox, "provider" | "id" | "email_address">;
  size?: "xs" | "sm";
}) {
  return (
    <Button
      size={size}
      nativeButton={false}
      render={<Link href={reconnectHref(mailbox)} prefetch={false} />}
    >
      <RefreshCw />
      {mailbox.provider === "imap" ? "Update app password" : "Reconnect"}
    </Button>
  );
}

/** Whole days left before an unverified Google grant lapses, or null. */
export function daysUntilExpiry(mailbox: Pick<Mailbox, "provider" | "connected_at">) {
  if (mailbox.provider !== "gmail" || !mailbox.connected_at) return null;
  const dies =
    new Date(mailbox.connected_at).getTime() +
    TESTING_TOKEN_DAYS * 24 * 60 * 60 * 1000;
  return Math.ceil((dies - Date.now()) / (24 * 60 * 60 * 1000));
}

/**
 * Shown only while the Google app is unverified. Silence would mean sorting
 * stops one morning with no explanation, which reads as the product breaking.
 */
export function ExpiryWarning({
  mailbox,
  testingMode,
}: {
  mailbox: Pick<Mailbox, "provider" | "id" | "email_address" | "connected_at" | "status">;
  testingMode: boolean;
}) {
  if (!testingMode || mailbox.status === "needs_reauth") return null;

  const days = daysUntilExpiry(mailbox);
  // Only worth saying in the last stretch; a fresh grant needs no warning.
  if (days === null || days > 3) return null;

  return (
    <Alert>
      <AlertTriangle />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-pretty">
          {days <= 0
            ? "Google's permission for this mailbox has run out. Sorting is paused until you reconnect."
            : `Google's permission runs out in ${days} day${days === 1 ? "" : "s"}. Reconnect and nothing pauses.`}{" "}
          <span className="text-muted-foreground">
            Google expires this weekly until Mailsort finishes its review.
          </span>
        </span>
        <ReconnectButton mailbox={mailbox} />
      </AlertDescription>
    </Alert>
  );
}
