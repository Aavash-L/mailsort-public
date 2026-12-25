"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ChevronDown, Copy, Lock, Plus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AppPage, PageHeader, Panel, Section, StatusPill } from "@/components/app-shell/page";
import { Avatar } from "./profile-settings";
import { SharedMailboxConnect } from "./shared-mailbox";
import { PLANS, planFor } from "@/lib/billing/plans";
import { TeamsExplainerCompact } from "@/components/marketing/teams-explainer";
import { cn } from "@/lib/utils";
import type { Invitation, Org, OrgRole } from "@/lib/db/types";
import type { Member } from "@/lib/orgs/team";
import type { OrgLimits } from "@/lib/billing/limits";

const ROLES: Array<{
  id: OrgRole;
  label: string;
  blurb: string;
  can: string[];
}> = [
  {
    id: "owner",
    label: "Owner",
    blurb: "Runs the workspace, including the bill.",
    can: [
      "Everything an admin can do",
      "Change the plan and payment details",
      "Make someone else an owner",
      "Delete the workspace",
    ],
  },
  {
    id: "admin",
    label: "Admin",
    blurb: "Runs the mail, not the money.",
    can: [
      "Invite and remove people",
      "Connect and disconnect mailboxes",
      "Edit rules for the whole team",
      "See every mailbox in the workspace",
    ],
  },
  {
    id: "member",
    label: "Member",
    blurb: "Their own mail, plus anything shared.",
    can: [
      "Connect their own mailboxes",
      "Use shared mailboxes like info@",
      "Write rules for their own mail",
      "Undo anything filed for them",
    ],
  },
];

const roleLabel = (role: OrgRole) => ROLES.find((r) => r.id === role)?.label ?? role;
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function TeamSettings({
  org,
  role,
  members,
  invitations,
  orgs,
  currentUserId,
  limits,
}: {
  org: Org;
  role: OrgRole;
  members: Member[];
  invitations: Invitation[];
  orgs: Array<{ id: string; name: string; role: OrgRole }>;
  currentUserId: string;
  limits: OrgLimits;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);

  const isAdmin = role === "owner" || role === "admin";
  const isOwner = role === "owner";
  // Each workspace carries its own plan, so what matters here is what *this*
  // one allows, not what the person's personal workspace is paying for.
  const canInvite = limits.members.canAdd;
  // Team features are a plan, not a permission. Someone on Pro should be able
  // to open this page and understand exactly what they are missing and what
  // it costs — a disabled button that does nothing teaches them neither.
  const hasTeamPlan = limits.members.limit > 1;
  const owners = members.filter((m) => m.role === "owner").length;
  const planName = planFor(limits.plan).name;

  async function call(
    url: string,
    init: RequestInit,
    key: string,
  ): Promise<unknown | null> {
    setBusy(key);
    setError(null);
    try {
      const response = await fetch(url, init);
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      router.refresh();
      return json;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return null;
    } finally {
      setBusy(null);
    }
  }

  const changeRole = (member: Member, next: OrgRole) =>
    call(
      `/api/orgs/${org.id}/members`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.userId, role: next }),
      },
      member.userId,
    );

  async function removeMember(member: Member) {
    const ok = await call(
      `/api/orgs/${org.id}/members?userId=${member.userId}`,
      { method: "DELETE" },
      member.userId,
    );
    if (ok) setRemoving(null);
  }

  const seatsText = hasTeamPlan
    ? `${limits.members.used} of ${limits.members.limit} seat${limits.members.limit === 1 ? "" : "s"} used`
    : "One person";

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <StatusPill tone={org.is_personal ? "neutral" : "active"}>
            {org.is_personal ? "Personal workspace" : "Team workspace"}
          </StatusPill>
        }
        title={org.name}
        description={
          <>
            {planName} plan · {members.length} member{members.length === 1 ? "" : "s"} ·
            you&apos;re {role === "owner" ? "an owner" : `a ${role}`}
          </>
        }
        actions={
          <>
            {hasTeamPlan ? (
              <Button variant="outline" size="lg" onClick={() => setCreateOpen(true)}>
                <Plus data-icon="inline-start" />
                New workspace
              </Button>
            ) : null}
            {isAdmin && canInvite ? (
              <Button size="lg" onClick={() => setInviteOpen(true)}>
                <UserPlus data-icon="inline-start" />
                Invite member
              </Button>
            ) : null}
          </>
        }
      />

      {orgs.length > 1 ? (
        <p className="text-muted-foreground -mt-3 mb-6 text-sm">
          You belong to {orgs.length} workspaces. Switch between them from the
          workspace menu.
        </p>
      ) : null}

      {error && !inviteOpen && !createOpen && !removing ? (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          {!hasTeamPlan ? <TeamPlanNotice orgId={org.id} planName={planName} personal={org.is_personal} /> : null}

          <Section
            id="people"
            title="People"
            description={
              isAdmin && !org.is_personal
                ? `${seatsText}. Owners handle billing; admins manage mailboxes, rules and people.`
                : seatsText
            }
          >
            <Panel className="overflow-hidden">
              <div className="border-border text-muted-foreground hidden grid-cols-[minmax(0,1fr)_9rem_7.5rem_6rem] gap-4 border-b px-4 py-2.5 text-xs font-medium sm:grid">
                <span>Name</span>
                <span>Role</span>
                <span>Joined</span>
                <span className="sr-only">Actions</span>
              </div>
              <ul className="divide-border divide-y">
                {members.map((member) => {
                  const isSelf = member.userId === currentUserId;
                  // The database refuses to remove the last owner; saying so up
                  // front is kinder than letting them click and read an error.
                  const lastOwner = member.role === "owner" && owners === 1;
                  const canEditRole = isAdmin && !org.is_personal && !lastOwner;

                  return (
                    <li
                      key={member.userId}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_9rem_7.5rem_6rem]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar name={member.fullName ?? member.email} url={member.avatarUrl} size="size-8" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {member.fullName ?? member.email}
                            {isSelf ? <span className="text-muted-foreground font-normal"> (you)</span> : null}
                          </p>
                          {member.fullName ? (
                            <p className="text-muted-foreground truncate text-xs">{member.email}</p>
                          ) : null}
                        </div>
                      </div>

                      <div className="justify-self-end sm:justify-self-start">
                        {canEditRole ? (
                          <RolePicker
                            value={member.role}
                            label={`Role for ${member.fullName ?? member.email}`}
                            disabled={busy !== null || (!isOwner && member.role === "owner")}
                            canPromoteToOwner={isOwner}
                            onChange={(next) => void changeRole(member, next)}
                          />
                        ) : (
                          <span className="text-sm">
                            {roleLabel(member.role)}
                            {lastOwner && !org.is_personal ? (
                              <span className="text-muted-foreground block text-xs">Only owner</span>
                            ) : null}
                          </span>
                        )}
                      </div>

                      <p className="text-muted-foreground text-sm tabular-nums">
                        <span className="sm:hidden">Joined </span>
                        {shortDate(member.joinedAt)}
                      </p>

                      <div className="justify-self-end">
                        {isAdmin && !isSelf && !lastOwner ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-muted-foreground hover:text-destructive"
                            disabled={busy !== null}
                            onClick={() => {
                              setError(null);
                              setRemoving(member);
                            }}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Panel>
            {isAdmin && !canInvite && hasTeamPlan ? (
              <p className="text-muted-foreground text-sm text-pretty">
                Every seat on this plan is in use. To invite someone else,{" "}
                <Link href={`/app/settings/billing?org=${org.id}`} className="text-foreground underline underline-offset-4">
                  review seats in Billing
                </Link>
                .
              </p>
            ) : null}
          </Section>

          {invitations.length > 0 ? (
            <Section
              id="pending"
              title={`Waiting to accept (${invitations.length})`}
              description="Invitation links expire after 14 days and only work for the invited address."
            >
              <Panel>
                <ul className="divide-border divide-y">
                  {invitations.map((invitation) => (
                    <li key={invitation.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{invitation.email}</p>
                        <p className="text-muted-foreground text-xs">
                          {roleLabel(invitation.role)} · expires {shortDate(invitation.expires_at)}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null}
                        onClick={() =>
                          call(
                            `/api/orgs/${org.id}/invitations?invitationId=${invitation.id}`,
                            { method: "DELETE" },
                            invitation.id,
                          )
                        }
                      >
                        Revoke
                      </Button>
                    </li>
                  ))}
                </ul>
              </Panel>
            </Section>
          ) : null}

          {isAdmin && !org.is_personal && limits.sharedMailboxes ? (
            <SharedMailboxConnect orgId={org.id} />
          ) : null}
        </div>

        <aside className="space-y-4">
          <Panel className="p-4">
            <h2 className="text-sm font-semibold">About this workspace</h2>
            <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed text-pretty">
              {org.is_personal
                ? "Your personal workspace is yours alone. Nobody on a team can see it. A team workspace is separate, with its own folders, rules, people and bill."
                : "A team workspace is shared: its own folders, rules, people and bill. Everyone's personal workspace stays private to them."}
            </p>
          </Panel>

          {!org.is_personal || isAdmin ? (
            <details className="bg-card border-border group rounded-xl border">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                What each role can do
                <ChevronDown className="text-muted-foreground size-4 transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="border-border space-y-4 border-t px-4 py-4">
                {ROLES.map((r) => (
                  <div key={r.id}>
                    <p className="text-sm font-medium">{r.label}</p>
                    <p className="text-muted-foreground text-xs text-pretty">{r.blurb}</p>
                    <ul className="mt-1.5 space-y-1">
                      {r.can.map((item) => (
                        <li key={item} className="flex gap-1.5 text-xs">
                          <Check className="text-primary mt-0.5 size-3 shrink-0" />
                          <span className="text-pretty">{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                <p className="text-muted-foreground text-xs text-pretty">
                  A workspace always keeps at least one owner &mdash; the last
                  one can&apos;t be demoted or removed. Promote someone else first.
                </p>
              </div>
            </details>
          ) : null}
        </aside>
      </div>

      <InviteDialog
        open={inviteOpen}
        onOpenChange={(next) => {
          setInviteOpen(next);
          if (!next) setError(null);
        }}
        orgId={org.id}
        busy={busy === "invite"}
        error={inviteOpen ? error : null}
        call={call}
      />

      <CreateWorkspaceDialog
        open={createOpen}
        onOpenChange={(next) => {
          setCreateOpen(next);
          if (!next) setError(null);
        }}
        busy={busy === "create"}
        error={createOpen ? error : null}
        onCreate={async (name) => {
          const json = (await call(
            "/api/orgs",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name }),
            },
            "create",
          )) as { orgId?: string } | null;
          if (json?.orgId) {
            setCreateOpen(false);
            router.push(`/app/settings/team?org=${json.orgId}`);
          }
        }}
      />

      <Dialog open={removing !== null} onOpenChange={(next) => !next && setRemoving(null)}>
        <DialogContent className="gap-4 p-6 duration-200 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              Remove {removing?.fullName ?? removing?.email}?
            </DialogTitle>
            <DialogDescription className="text-pretty">
              They lose access to {org.name}. Their personal workspace
              isn&apos;t affected, and no mail is deleted.
            </DialogDescription>
          </DialogHeader>
          {error && removing ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter className="-mx-6 -mb-6 p-4">
            <Button variant="outline" onClick={() => setRemoving(null)} disabled={busy !== null}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy !== null}
              onClick={() => removing && void removeMember(removing)}
            >
              {busy ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppPage>
  );
}

function InviteDialog({
  open,
  onOpenChange,
  orgId,
  busy,
  error,
  call,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  busy: boolean;
  error: string | null;
  call: (url: string, init: RequestInit, key: string) => Promise<unknown | null>;
}) {
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<OrgRole>("member");
  const [sent, setSent] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    const address = email.trim();
    if (!address) return;
    const json = (await call(
      `/api/orgs/${orgId}/invitations`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address, role: inviteRole }),
      },
      "invite",
    )) as { url?: string } | null;
    if (json?.url) {
      setSent({ email: address, url: json.url });
      setEmail("");
    }
  }

  function copy() {
    if (!sent) return;
    void navigator.clipboard.writeText(sent.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setSent(null);
          setCopied(false);
        }
      }}
    >
      <DialogContent className="gap-5 p-6 duration-200 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">
            {sent ? "Invitation ready" : "Invite a member"}
          </DialogTitle>
          <DialogDescription className="text-pretty">
            {sent
              ? `Send ${sent.email} this link. It expires in 14 days and only works for that address — forwarding it does nothing.`
              : "Mailsort creates a link for you to send. It doesn't email anyone."}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {sent ? (
          <>
            <div className="flex gap-2">
              <Input
                readOnly
                value={sent.url}
                aria-label="Invitation link"
                className="font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button variant="outline" onClick={copy} className="shrink-0">
                {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <DialogFooter className="-mx-6 -mb-6 p-4">
              <Button variant="outline" onClick={() => setSent(null)}>
                Invite someone else
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={invite} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="invite-email">Email address</Label>
              <Input
                id="invite-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="colleague@company.com"
                disabled={busy}
                autoFocus
                required
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Role</legend>
              {ROLES.filter((r) => r.id !== "owner").map((r) => (
                <label
                  key={r.id}
                  className={cn(
                    "border-border flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors duration-150",
                    "has-[:checked]:border-primary/60 has-[:checked]:bg-accent/50 has-[:focus-visible]:ring-ring/40 has-[:focus-visible]:ring-3",
                  )}
                >
                  <input
                    type="radio"
                    name="invite-role"
                    value={r.id}
                    checked={inviteRole === r.id}
                    onChange={() => setInviteRole(r.id)}
                    className="accent-primary mt-0.5 size-4"
                  />
                  <span>
                    <span className="block text-sm font-medium">{r.label}</span>
                    <span className="text-muted-foreground block text-xs">{r.blurb}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            <DialogFooter className="-mx-6 -mb-6 p-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !email.trim()}>
                {busy ? "Creating link…" : "Create invitation"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateWorkspaceDialog({
  open,
  onOpenChange,
  busy,
  error,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  error: string | null;
  onCreate: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-5 p-6 duration-200 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Create a separate workspace</DialogTitle>
          <DialogDescription className="text-pretty">
            Optional. It gets its own folders, rules, people and billing &mdash;
            useful when work and personal shouldn&apos;t share a structure.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void onCreate(name.trim());
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="workspace-name">Workspace name</Label>
            <Input
              id="workspace-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Inc"
              disabled={busy}
              autoFocus
              required
            />
          </div>
          <DialogFooter className="-mx-6 -mb-6 p-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy ? "Creating…" : "Create workspace"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RolePicker({
  value,
  label,
  disabled,
  canPromoteToOwner,
  onChange,
}: {
  value: OrgRole;
  label: string;
  disabled?: boolean;
  canPromoteToOwner: boolean;
  onChange: (role: OrgRole) => void;
}) {
  // Only an owner can mint another owner; an admin promoting itself would be
  // a privilege escalation, and the API refuses it either way.
  const options = ROLES.filter((r) => r.id !== "owner" || canPromoteToOwner);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button size="sm" variant="outline" disabled={disabled} aria-label={label}>
            {roleLabel(value)}
            <ChevronDown data-icon="inline-end" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-64">
        {options.map((option) => (
          <DropdownMenuItem
            key={option.id}
            onClick={() => option.id !== value && onChange(option.id)}
          >
            <div className="flex w-full items-start gap-2">
              <Check
                className={`mt-0.5 size-3.5 shrink-0 ${
                  option.id === value ? "" : "invisible"
                }`}
              />
              <div className="min-w-0">
                <p className="text-sm">{option.label}</p>
                <p className="text-muted-foreground text-xs text-pretty">
                  {option.blurb}
                </p>
              </div>
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * What someone without a Team plan sees. The honest answer to "can I use this
 * with my colleagues": yes, on a different plan, in a separate workspace.
 */
function TeamPlanNotice({
  orgId,
  planName,
  personal,
}: {
  orgId: string;
  planName: string;
  personal: boolean;
}) {
  const monthly = ((PLANS.team.monthlyCents ?? 0) / 100).toFixed(2);

  return (
    <Panel className="p-5">
      <div className="flex gap-3">
        <span className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-lg">
          <Lock className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Inviting people needs the Team plan</h2>
          <p className="text-muted-foreground mt-1 text-sm leading-relaxed text-pretty">
            {personal ? "This personal workspace" : "This workspace"} is on {planName},
            which covers one person. Team is a separate, shared workspace with
            its own folders, rules and bill &mdash; nothing you&apos;ve set up here
            changes.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button nativeButton={false} render={<Link href={`/app/settings/billing?org=${orgId}`} />}>
              See Team in Billing
            </Button>
            <p className="text-muted-foreground text-sm tabular-nums">
              ${monthly} per seat per month
            </p>
          </div>
          <details className="group mt-4">
            <summary className="text-muted-foreground hover:text-foreground flex w-fit cursor-pointer list-none items-center gap-1 text-sm [&::-webkit-details-marker]:hidden">
              What Team adds
              <ChevronDown className="size-4 transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="mt-3">
              <TeamsExplainerCompact />
            </div>
          </details>
        </div>
      </div>
    </Panel>
  );
}
