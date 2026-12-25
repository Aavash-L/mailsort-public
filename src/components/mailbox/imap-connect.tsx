"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Eye, EyeOff, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AppPage, PageHeader, Panel } from "@/components/app-shell/page";

/**
 * Connecting an app-password mailbox, and replacing a password that stopped
 * working. One component for both: the steps to get a password are the same,
 * and people arrive at "update" having forgotten how they did it the first
 * time.
 *
 * The password lives in component state only until it is sent, and is
 * cleared the moment the server has answered.
 */

export interface ImapPresetView {
  id: string;
  name: string;
  label: string;
  appPasswordUrl: string;
  docsUrl: string;
  appPasswordFormat: string;
  steps: string[];
}

type Mode =
  | { kind: "connect"; orgId?: string }
  | { kind: "update"; mailboxId: string; email: string; lastError: string | null };

/** What to say beyond the server's own sentence, keyed by failure. */
function hintFor(code: string | undefined, provider: string): string | null {
  switch (code) {
    case "wrong_password":
      return `Paste the app password ${provider} generated, not the password you sign in with. If you've lost it, generate a new one; it's fine to have several.`;
    case "account_locked":
      return `Sign in to ${provider} in your browser, deal with anything it asks, then try again here.`;
    case "wrong_domain":
      return `Mailsort connects to the address you sign in to ${provider} with.`;
    case "rate_limited":
      return `Too many failed attempts in a row can get a ${provider} account locked, so we pause after ten.`;
    default:
      return null;
  }
}

export function ImapConnect({ preset, mode }: { preset: ImapPresetView; mode: Mode }) {
  const router = useRouter();
  const [email, setEmail] = useState(mode.kind === "update" ? mode.email : "");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; code?: string } | null>(null);

  const updating = mode.kind === "update";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setFailure(null);
    try {
      const response = await fetch(
        updating ? `/api/mailbox/${mode.mailboxId}/app-password` : "/api/mailbox/imap/connect",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            updating
              ? { password }
              : { preset: preset.id, email, password, orgId: mode.kind === "connect" ? mode.orgId : undefined },
          ),
        },
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        next?: string;
      };
      // Whatever happened, the password has done its job in this tab.
      setPassword("");
      if (!response.ok) {
        setFailure({ message: json.error ?? "That didn't work. Try again.", code: json.code });
        return;
      }
      router.push(updating ? `/app/mailbox/${mode.mailboxId}?updated=app-password` : (json.next ?? "/app"));
      router.refresh();
    } catch {
      setFailure({ message: "Couldn't reach Mailsort. Check your connection and try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <AppPage width="narrow">
      <PageHeader
        title={updating ? "Update app password" : `Connect ${preset.label}`}
        description={
          updating
            ? `${preset.name} stopped accepting the app password for ${mode.email}. Make a new one and paste it below, then switch sorting back on.`
            : `${preset.name} connects with an app password, a separate password just for Mailsort. It takes about a minute.`
        }
      />

      {updating && mode.lastError ? (
        <Alert className="mb-6">
          <AlertDescription>{mode.lastError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-6">
        <Panel className="p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <span className="bg-accent text-accent-foreground grid size-9 shrink-0 place-items-center rounded-lg">
              <KeyRound className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 className="font-semibold tracking-tight">Why an app password?</h2>
              <p className="text-muted-foreground mt-1 text-sm leading-relaxed text-pretty">
                {preset.name} doesn&apos;t let other apps sign in with your normal password,
                and it has no &ldquo;Sign in with {preset.name}&rdquo; button for mail. An app
                password is its answer: a separate password that opens your mailbox but
                not your {preset.name} account settings. Mailsort uses it only to read
                sender, subject and preview and to move mail into folders. Deleting it
                in {preset.name} cuts Mailsort off instantly.
              </p>
            </div>
          </div>

          <ol className="mt-5 space-y-3">
            {preset.steps.map((step, index) => (
              <li key={step} className="flex gap-3 text-sm leading-relaxed">
                <span className="border-border text-foreground mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-[11px] font-semibold tabular-nums">
                  {index + 1}
                </span>
                <span className="text-pretty">{step}</span>
              </li>
            ))}
          </ol>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              nativeButton={false}
              render={<a href={preset.appPasswordUrl} target="_blank" rel="noopener noreferrer" />}
            >
              Open {preset.name}&apos;s app password page
              <ArrowUpRight data-icon="inline-end" />
            </Button>
            <a
              href={preset.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground text-sm underline underline-offset-4"
            >
              {preset.name}&apos;s own instructions
            </a>
          </div>
        </Panel>

        <Panel className="p-5 sm:p-6">
          <form onSubmit={submit} className="space-y-4" autoComplete="off">
            <div className="space-y-1.5">
              <Label htmlFor="imap-email">{preset.name} email address</Label>
              <Input
                id="imap-email"
                type="email"
                inputMode="email"
                autoComplete="username"
                placeholder={`you@${preset.id === "yahoo" ? "yahoo.com" : "example.com"}`}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={updating || pending}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="imap-app-password">App password</Label>
              <div className="relative">
                <Input
                  id="imap-app-password"
                  name="app-password"
                  type={reveal ? "text" : "password"}
                  // Not "current-password": a password manager would offer the
                  // person's real Yahoo password here, which is exactly wrong.
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={preset.appPasswordFormat}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={pending}
                  aria-invalid={failure?.code === "wrong_password" ? true : undefined}
                  className="pr-10 font-mono"
                  required
                />
                <button
                  type="button"
                  onClick={() => setReveal((r) => !r)}
                  className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-lg"
                  aria-label={reveal ? "Hide app password" : "Show app password"}
                >
                  {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <p className="text-muted-foreground text-xs">
                This is the one {preset.name} just showed you, not your {preset.name} password.
              </p>
            </div>

            {failure ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription className="space-y-1">
                  <span className="block">{failure.message}</span>
                  {hintFor(failure.code, preset.name) ? (
                    <span className="block opacity-90">{hintFor(failure.code, preset.name)}</span>
                  ) : null}
                  {failure.code === "unverified" ? (
                    <Link href="/verify" className="block underline underline-offset-4">
                      Confirm your email
                    </Link>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={pending || !password || !email}>
              {pending ? (
                <>
                  <Loader2 className="animate-spin" />
                  Checking with {preset.name}…
                </>
              ) : updating ? (
                "Save new app password"
              ) : (
                `Connect ${preset.name}`
              )}
            </Button>
          </form>

          <p className="text-muted-foreground mt-5 flex gap-2 text-xs leading-relaxed text-pretty">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
            <span>
              We check it with {preset.name} before keeping it, then store it encrypted
              where only our mail service can read it. It&apos;s never shown again,
              not even to you. {updating ? "" : "Nothing moves until you approve a folder plan."}
            </span>
          </p>
        </Panel>
      </div>
    </AppPage>
  );
}
