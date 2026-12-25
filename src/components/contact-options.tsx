"use client";

import { useState } from "react";
import { Check, Copy, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Ways to reach us that all actually work.
 *
 * A bare `mailto:` is the usual answer and it is unreliable: it hands off to
 * whatever the operating system has registered as the mail handler, which may
 * be an app the person never uses, a different browser from the one they are
 * reading in, or nothing at all. Someone who clicks Help and gets a dead end
 * is exactly the person who most needed it to work.
 *
 * So: the address is shown in full and can be copied in one click, the
 * webmail links are ordinary https and open wherever they are already, and
 * the mail-app link is offered last for the people it does suit.
 */
export function ContactOptions({
  email,
  subject,
}: {
  email: string;
  subject?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the address is on screen either way,
      // so there is nothing to recover from and nothing worth alarming
      // somebody about.
      setCopied(false);
    }
  }

  const encoded = encodeURIComponent(subject ?? "");
  const gmail =
    "https://mail.google.com/mail/?view=cm&fs=1&to=" +
    encodeURIComponent(email) +
    (subject ? `&su=${encoded}` : "");
  const outlook =
    "https://outlook.live.com/mail/0/deeplink/compose?to=" +
    encodeURIComponent(email) +
    (subject ? `&subject=${encoded}` : "");

  return (
    <div className="space-y-4">
      <div className="border-border bg-card flex flex-wrap items-center gap-3 rounded-xl border p-4">
        <span className="min-w-0 flex-1 truncate font-mono text-sm">{email}</span>
        <Button size="sm" variant="outline" onClick={() => void copy()}>
          {copied ? (
            <>
              <Check className="size-4" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-4" aria-hidden="true" />
              Copy
            </>
          )}
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {/*
          * Ordinary https, so these open in whatever browser the person is
          * already reading in — unlike mailto:, which the OS may route to a
          * different browser entirely.
          */}
        <Button size="sm" variant="outline" nativeButton={false} render={
          <a href={gmail} target="_blank" rel="noreferrer noopener" />
        }>
          Write in Gmail
        </Button>
        <Button size="sm" variant="outline" nativeButton={false} render={
          <a href={outlook} target="_blank" rel="noreferrer noopener" />
        }>
          Write in Outlook
        </Button>
        <Button size="sm" variant="ghost" nativeButton={false} render={
          <a href={`mailto:${email}${subject ? `?subject=${encoded}` : ""}`} />
        }>
          <Mail className="size-4" aria-hidden="true" />
          Use my mail app
        </Button>
      </div>
    </div>
  );
}
