import Link from "next/link";
import { Button } from "@/components/ui/button";
import { configuredProviders } from "@/lib/env";
import { googleVerified } from "@/lib/google/slots";
import { Mail } from "lucide-react";
import { enabledImapPresets } from "@/lib/imap/presets";
import { isImapConfigured } from "@/lib/imap/service";
import { GoogleLogo, MicrosoftLogo } from "./provider-logos";

/**
 * Microsoft leads.
 *
 * Not a design preference: Microsoft has no cap on how many people may
 * connect, and Google caps an unverified app at a hundred for the life of the
 * project. Pointing the front door at the unlimited provider is the whole
 * launch strategy, and Gmail says plainly what it costs to go that way.
 */

const PROVIDERS = [
  {
    id: "microsoft",
    label: "Continue with Microsoft",
    connectLabel: "Connect Outlook or Microsoft 365",
    status: "Available",
    logo: <MicrosoftLogo />,
  },
  {
    id: "google",
    label: "Continue with Google",
    connectLabel: "Connect Gmail",
    status: "Limited beta",
    logo: <GoogleLogo />,
  },
] as const;

export function ProviderButtons({
  intent = "signin",
  redirectTo = "/app",
  orgId,
}: {
  intent?: "signin" | "connect";
  redirectTo?: string;
  orgId?: string;
}) {
  // Only offer what this deployment has credentials for; a button that always
  // 500s is worse than no button.
  const available = configuredProviders();
  const usable = PROVIDERS.filter((p) => available.includes(p.id));

  // App-password providers are for connecting a mailbox, never for signing
  // in, and only exist where the IMAP service is deployed. Always last:
  // Microsoft leads, Google follows, then these.
  const imap = intent === "connect" && isImapConfigured() ? enabledImapPresets() : [];

  if (usable.length === 0 && imap.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No mail providers are configured on this deployment yet.
      </p>
    );
  }

  const gmailIsBeta = !googleVerified();

  return (
    <div className="flex flex-col gap-3">
      {usable.map((provider, index) => {
        const params = new URLSearchParams({ intent, redirectTo });
        if (orgId) params.set("orgId", orgId);
        const primary = index === 0;

        return (
          <div key={provider.id} className="space-y-1.5">
            <Button
              variant={primary ? "default" : "outline"}
              size="lg"
              className="h-11 w-full justify-start gap-3"
              nativeButton={false}
              // Never prefetched: the start route sets OAuth state cookies and
              // redirects to the provider, which a background fetch must not do.
              render={
                <Link
                  href={`/api/auth/${provider.id}/start?${params}`}
                  prefetch={false}
                />
              }
            >
              <span
                className={
                  primary
                    ? "grid size-6 place-items-center rounded-md bg-white"
                    : "grid size-6 place-items-center"
                }
              >
                {provider.logo}
              </span>
              {intent === "connect" ? provider.connectLabel : provider.label}
              {provider.id === "google" && gmailIsBeta ? (
                <span className="text-muted-foreground ml-auto text-xs font-normal">
                  {provider.status}
                </span>
              ) : null}
            </Button>

            {provider.id === "google" && gmailIsBeta ? (
              <p className="text-muted-foreground text-xs text-pretty">
                Gmail is in limited beta &mdash; you&apos;ll see a Google
                &ldquo;unverified app&rdquo; warning during setup.{" "}
                <Link
                  href="/gmail-beta"
                  className="underline underline-offset-4"
                >
                  Here&apos;s why
                </Link>
                .
              </p>
            ) : null}
          </div>
        );
      })}

      {imap.map((preset) => {
        const params = new URLSearchParams();
        if (orgId) params.set("orgId", orgId);
        const query = params.size ? `?${params}` : "";
        return (
          <div key={preset.id} className="space-y-1.5">
            <Button
              variant="outline"
              size="lg"
              className="h-11 w-full justify-start gap-3"
              nativeButton={false}
              render={<Link href={`/app/connect/${preset.id}${query}`} />}
            >
              <span className="grid size-6 place-items-center">
                <Mail className="text-muted-foreground size-4" />
              </span>
              Connect {preset.label}
            </Button>
            <p className="text-muted-foreground text-xs text-pretty">
              {preset.name} needs an app password, a separate password you make in
              your {preset.name} security settings. We&apos;ll walk you through it; it
              takes about a minute.
            </p>
          </div>
        );
      })}
    </div>
  );
}
