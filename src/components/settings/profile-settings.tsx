"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PLANS } from "@/lib/billing/plans";
import { AppPage, PageHeader } from "@/components/app-shell/page";
import type { QuotaState } from "@/lib/billing/plans";
import type { OrgLimits } from "@/lib/billing/limits";
import type { BillingPlan, OrgRole } from "@/lib/db/types";

export function ProfileSettings({
  email,
  fullName,
  avatarUrl,
  memberSince,
  orgName,
  role,
  plan,
  quota,
  limits,
  mailboxCount,
  sortedAllTime,
}: {
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  memberSince: string;
  orgName: string;
  role: OrgRole;
  plan: BillingPlan;
  quota: QuotaState;
  limits: OrgLimits;
  mailboxCount: number;
  sortedAllTime: number;
}) {
  const router = useRouter();
  const [name, setName] = useState(fullName ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = name.trim() !== (fullName ?? "").trim() && name.trim().length > 0;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/account/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: name.trim() }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppPage width="narrow">
      <PageHeader
        title="Profile"
        description="Your details, and what your plan includes."
        eyebrow={
          <div className="flex items-center gap-3">
            <Avatar name={fullName ?? email} url={avatarUrl} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{fullName ?? email}</p>
              <p className="text-muted-foreground truncate text-xs">{email}</p>
            </div>
          </div>
        }
      />

      {error ? (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your details</CardTitle>
            <CardDescription>
              Your email comes from the account you signed in with and can&apos;t
              be changed here.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="name">
                Name
              </label>
              <div className="flex gap-2">
                <Input
                  id="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => event.key === "Enter" && dirty && save()}
                  disabled={saving}
                />
                <Button onClick={save} disabled={!dirty || saving}>
                  {saved ? "Saved" : "Save"}
                </Button>
              </div>
            </div>

            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="text-muted-foreground">Email</dt>
              <dd className="truncate">{email}</dd>
              <dt className="text-muted-foreground">Workspace</dt>
              <dd className="truncate">
                {orgName}{" "}
                <span className="text-muted-foreground">&middot; {role}</span>
              </dd>
              <dt className="text-muted-foreground">Joined</dt>
              <dd>{new Date(memberSince).toLocaleDateString()}</dd>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="text-base">
                {PLANS[plan].name} plan
              </CardTitle>
              <CardDescription>{PLANS[plan].blurb}</CardDescription>
            </div>
            <Badge variant={plan === "free" ? "secondary" : "default"}>
              {PLANS[plan].name}
            </Badge>
          </CardHeader>

          <CardContent className="space-y-4">
            {quota.limit !== null ? (
              <div className="space-y-1.5">
                <Progress
                  value={Math.min(
                    100,
                    Math.round((quota.used / quota.limit) * 100),
                  )}
                />
                <p className="text-muted-foreground text-sm text-pretty tabular-nums">
                  {quota.kind === "lifetime"
                    ? `${Math.min(quota.used, quota.limit)} of ${quota.limit} free emails used`
                    : `${quota.used} of ${quota.limit} emails sorted this month`}
                  {quota.exhausted
                    ? quota.kind === "lifetime"
                      ? " — sorting has stopped, and the free allowance doesn't refill"
                      : " — sorting is paused until your allowance renews"
                    : ` · ${quota.remaining} left`}
                </p>
              </div>
            ) : (
              <p className="text-muted-foreground text-sm tabular-nums">
                {sortedAllTime} emails filed so far. Your allowance is the one
                agreed with you.
              </p>
            )}

            <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
              <dt className="text-muted-foreground">Mailboxes</dt>
              <dd className="tabular-nums">
                {mailboxCount} of {limits.mailboxes.limit}
              </dd>
              <dt className="text-muted-foreground">Catch-up window</dt>
              <dd>{limits.backfillWindowDays} days</dd>
              <dt className="text-muted-foreground">Folders</dt>
              <dd>{limits.maxFolders ?? "No limit"}</dd>
              <dt className="text-muted-foreground">Shared mailboxes</dt>
              <dd>{limits.sharedMailboxes ? "Included" : "Team plan"}</dd>
            </dl>

            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={plan === "free" ? "default" : "outline"}
                nativeButton={false}
                render={<Link href="/app/settings/billing" />}
              >
                {plan === "free" ? "See plans" : "Manage plan"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                nativeButton={false}
                render={<Link href="/app/settings/team" />}
              >
                Team
              </Button>
              <Button
                size="sm"
                variant="ghost"
                nativeButton={false}
                render={<Link href="/app/settings/data" />}
              >
                Data and privacy
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppPage>
  );
}

export function Avatar({
  name,
  url,
  size = "size-11",
}: {
  name: string;
  url: string | null;
  size?: string;
}) {
  if (url) {
    // next/image would need every provider's avatar host allowlisted, and
    // Google rotates theirs. A 96px avatar is not worth that coupling.
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        referrerPolicy="no-referrer"
        className={`${size} shrink-0 rounded-full object-cover`}
      />
    );
  }

  return (
    <span
      className={`bg-muted text-muted-foreground ${size} flex shrink-0 items-center justify-center rounded-full text-sm font-medium`}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

function initials(name: string): string {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return (parts[0]?.[0] ?? "?").toUpperCase() + (parts[1]?.[0]?.toUpperCase() ?? "");
}
