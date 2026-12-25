"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";

export function VerifyForm({ email, next }: { email: string; next: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/signup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      router.push(next);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
    }
  }

  async function resend() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/signup/verify", { method: "PUT" });
      const json = await response.json();
      if (!response.ok) {
        setCooldown(json.retryAfterSeconds ?? 60);
        throw new Error(json.error ?? "That didn't work");
      }
      setNotice("Sent. Check your inbox.");
      setCooldown(60);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      <Input
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        onKeyDown={(e) => e.key === "Enter" && void submit()}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="000000"
        disabled={busy}
        className="text-center font-mono text-2xl tracking-[0.4em]"
        aria-label={`Six-digit code sent to ${email}`}
      />

      <Button
        size="lg"
        className="w-full"
        onClick={submit}
        disabled={busy || code.length !== 6}
      >
        {busy ? "Checking…" : "Verify"}
      </Button>

      <Button
        variant="ghost"
        size="sm"
        className="w-full"
        onClick={resend}
        disabled={busy || cooldown > 0}
      >
        {cooldown > 0 ? `Send another in ${cooldown}s` : "Send another code"}
      </Button>
    </div>
  );
}
