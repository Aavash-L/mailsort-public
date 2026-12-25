import { Badge } from "@/components/ui/badge";
import { PLANS } from "@/lib/billing/plans";
import { MEMBER_STATUS_LABELS, type MemberStatus, type Person } from "@/lib/admin/metrics";

/**
 * Everyone with an account, and what each is actually doing.
 *
 * Deliberately read-only. Pausing someone else's sorting from here would be
 * a support action taken without them asking, and the product's rule is that
 * sorting only ever resumes from their own click.
 */

const TONE: Record<MemberStatus, "default" | "secondary" | "outline" | "destructive"> = {
  sorting: "default",
  paused: "secondary",
  needs_reauth: "destructive",
  setup: "outline",
  no_mailbox: "outline",
};

/** Broken first, then quiet, then working: the list is a to-do, not a census. */
const ORDER: MemberStatus[] = ["needs_reauth", "setup", "paused", "no_mailbox", "sorting"];

export function Members({ people }: { people: Person[] }) {
  if (people.length === 0) {
    return <p className="text-muted-foreground text-sm">Nobody has signed up yet.</p>;
  }

  const sorted = [...people].sort(
    (a, b) =>
      ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
      (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""),
  );

  return (
    <ul className="divide-border divide-y">
      {sorted.map((person) => (
        <li key={person.userId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm">{person.email}</p>
            <p className="text-muted-foreground truncate text-xs">
              {[
                person.name,
                person.orgName,
                `${person.mailboxes} ${person.mailboxes === 1 ? "mailbox" : "mailboxes"}`,
                `seen ${ago(person.lastSeen)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant={person.plan === "free" ? "outline" : "secondary"}>
              {PLANS[person.plan].name}
              {person.granted ? " · granted" : ""}
            </Badge>
            <Badge variant={TONE[person.status]}>{MEMBER_STATUS_LABELS[person.status]}</Badge>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** "Seen" is the last sign-in; a server cannot see somebody sign out. */
function ago(iso: string | null): string {
  if (!iso) return "never";
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? "a month ago" : `${months} months ago`;
}
