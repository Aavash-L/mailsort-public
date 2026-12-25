"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

export function ForgotPasswordForm() {
  const router = useRouter();
  const [stage, setStage] = useState<"ask" | "reset">("ask");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      setNotice(json.message);
      setStage("reset");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/password", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), code: code.trim(), password }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      router.push("/sign-in?reset=1");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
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
          <AlertDescription className="text-pretty">{notice}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="forgot-email">Email</Label>
        <Input
          id="forgot-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && stage === "ask" && void ask()}
          disabled={busy || stage === "reset"}
          autoComplete="email"
        />
      </div>

      {stage === "ask" ? (
        <Button size="lg" className="w-full" onClick={ask} disabled={busy || !email.trim()}>
          {busy ? "Sending…" : "Send me a code"}
        </Button>
      ) : (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="forgot-code">Code</Label>
            <Input
              id="forgot-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              disabled={busy}
              className="text-center font-mono text-xl tracking-[0.35em]"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forgot-password">New password</Label>
            <Input
              id="forgot-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void reset()}
              disabled={busy}
              autoComplete="new-password"
            />
            <p className="text-muted-foreground text-xs">At least 10 characters.</p>
          </div>
          <Button
            size="lg"
            className="w-full"
            onClick={reset}
            disabled={busy || code.length !== 6 || password.length < 10}
          >
            {busy ? "Setting…" : "Set new password"}
          </Button>
        </>
      )}
    </div>
  );
}
