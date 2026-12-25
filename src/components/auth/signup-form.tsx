"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
    };
  }
}

/** Email and password, then a six-digit code before anything can connect. */
export function SignupForm({
  siteKey,
  next = "/app",
}: {
  siteKey: string | null;
  next?: string;
}) {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const widget = useRef<HTMLDivElement>(null);
  const token = useRef<string>("");

  useEffect(() => {
    if (!siteKey || !widget.current || !window.turnstile) return;
    window.turnstile.render(widget.current, {
      sitekey: siteKey,
      callback: (value: string) => {
        token.current = value;
      },
    });
  }, [siteKey]);

  async function submit() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          password,
          fullName: fullName.trim() || undefined,
          turnstileToken: token.current || undefined,
        }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      if (json.checkEmail) {
        setNotice(json.message);
        setBusy(false);
        return;
      }
      // The address is checked before a mailbox is connected; carrying the
      // destination through means the plan survives that step too.
      router.push(`/verify?next=${encodeURIComponent(next)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {notice ? (
        <Alert role="status">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="name">Name</Label>
        <Input
          id="name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          disabled={busy}
          autoComplete="name"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
          autoComplete="email"
          required
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void submit()}
          disabled={busy}
          autoComplete="new-password"
          required
        />
        <p className="text-muted-foreground text-xs">
          At least 10 characters. Length helps more than symbols.
        </p>
      </div>

      {siteKey ? <div ref={widget} /> : null}

      <Button
        size="lg"
        className="w-full"
        onClick={submit}
        disabled={busy || !email.trim() || password.length < 10}
      >
        {busy ? "Creating your account…" : "Create account"}
      </Button>
    </div>
  );
}
