"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { PLANS } from "@/lib/billing/plans";
import type { BillingPlan } from "@/lib/db/types";
import type { GrantedOrg } from "@/lib/billing/grant";
import type { Person } from "@/lib/admin/metrics";

const CHOICES: BillingPlan[] = ["pro", "creator", "team"];

/**
 * Hand someone a plan without charging them. Free is how a grant is taken
 * back, so it sits with the others rather than behind a separate control.
 */
export function GrantPlan({
  granted,
  people,
}: {
  granted: GrantedOrg[];
  people: Person[];
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [query, setQuery] = useState("");
  const [seats, setSeats] = useState("1");
  const [busy, setBusy] = useState<BillingPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function grant(plan: BillingPlan) {
    setBusy(plan);
    setError(null);
    setDone(null);
    try {
      const response = await fetch("/api/admin/grant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: target,
          plan,
          seats: PLANS[plan].perSeat ? Number(seats) || 1 : undefined,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");

      setDone(
        plan === "free"
          ? `${json.email} is back on Free.`
          : `${json.email} is on ${PLANS[plan as BillingPlan].name}. Nothing is being charged.`,
      );
      setEmail("");
      setQuery("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  // Picked from the list, or typed in full for somebody the list has not
  // loaded (it holds the most recent 500 accounts).
  const typed = query.trim();
  const target = email || (/.+@.+\..+/.test(typed) ? typed : "");
  const ready = target.length > 0 && busy === null;

  /**
   * Search rather than recall: granting to a mistyped address fails, but
   * granting to the wrong real address quietly gives somebody a free plan.
   */
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? people
        .filter(
          (person) =>
            person.email.toLowerCase().includes(needle) ||
            (person.name ?? "").toLowerCase().includes(needle) ||
            (person.orgName ?? "").toLowerCase().includes(needle),
        )
        .slice(0, 6)
    : [];

  return (
    <div className="space-y-4">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="text-pretty">{error}</AlertDescription>
        </Alert>
      ) : null}
      {done ? (
        <Alert>
          <AlertDescription className="text-pretty">{done}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="grant-email">Their email</Label>
          <Input
            id="grant-email"
            type="email"
            autoComplete="off"
            placeholder="Search a name or address"
            value={email || query}
            onChange={(e) => {
              // Typing searches; picking from the list fills the address.
              setQuery(e.target.value);
              setEmail("");
            }}
          />
          {matches.length > 0 ? (
            <ul className="border-border divide-border max-h-56 divide-y overflow-y-auto rounded-lg border">
              {matches.map((person) => (
                <li key={person.userId}>
                  <button
                    type="button"
                    className="hover:bg-muted/60 flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors duration-150"
                    onClick={() => {
                      setEmail(person.email);
                      setQuery("");
                    }}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{person.email}</span>
                      <span className="text-muted-foreground block truncate text-xs">
                        {[
                          person.name,
                          person.orgName,
                          `${person.mailboxes} ${person.mailboxes === 1 ? "mailbox" : "mailboxes"}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <Badge variant={person.plan === "free" ? "outline" : "secondary"}>
                      {PLANS[person.plan].name}
                      {person.granted ? " · granted" : ""}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : query.trim().length > 0 ? (
            <p className="text-muted-foreground text-xs">
              Nobody matches &ldquo;{query.trim()}&rdquo;. A plan attaches to an
              account that already exists.
            </p>
          ) : null}
        </div>
        <div className="w-24 space-y-1.5">
          <Label htmlFor="grant-seats">Seats</Label>
          <Input
            id="grant-seats"
            type="number"
            min={1}
            max={100}
            value={seats}
            onChange={(e) => setSeats(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {CHOICES.map((plan) => (
          <Button
            key={plan}
            size="sm"
            disabled={!ready}
            onClick={() => grant(plan)}
          >
            {busy === plan ? "Granting…" : `Give ${PLANS[plan].name}`}
          </Button>
        ))}
        <Button
          size="sm"
          variant="outline"
          disabled={!ready}
          onClick={() => grant("free")}
        >
          {busy === "free" ? "Revoking…" : "Back to Free"}
        </Button>
      </div>

      <p className="text-muted-foreground text-xs text-pretty">
        They need an account already &mdash; a plan attaches to a workspace, not
        to an invitation. Seats only apply to Team. A grant is refused if their
        workspace has a live Stripe subscription, because the next webhook would
        undo it.
      </p>

      {granted.length > 0 ? (
        <div className="space-y-2 border-t pt-4">
          <p className="text-sm font-medium">
            On a granted plan &mdash; {granted.length}
          </p>
          <ul className="space-y-1 text-sm">
            {granted.map((row) => (
              <li key={row.orgId} className="flex items-center gap-2">
                <Badge variant="secondary">{row.plan}</Badge>
                <span className="text-muted-foreground truncate">
                  {row.orgName}
                  {row.seats > 1 ? ` · ${row.seats} seats` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
