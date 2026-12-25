"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";

export function WaitlistForm({ defaultEmail }: { defaultEmail: string }) {
  const [email, setEmail] = useState(defaultEmail);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), provider: "google" }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Alert>
        <AlertDescription className="text-pretty">
          You&apos;re on the list. We&apos;ll email {email} as soon as Gmail
          opens up, and not for anything else.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void join()}
          placeholder="you@gmail.com"
          disabled={busy}
          className="min-w-56 flex-1"
        />
        <Button onClick={join} disabled={busy || !email.trim()}>
          {busy ? "…" : "Tell me when it opens"}
        </Button>
      </div>
      {error ? (
        <p className="text-destructive text-sm text-pretty">{error}</p>
      ) : null}
    </div>
  );
}
