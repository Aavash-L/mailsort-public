import { Check, Minus } from "lucide-react";
import { CATCH_UP_CAP, PLANS, SELF_SERVE_PLANS } from "@/lib/billing/plans";
import type { PlanDefinition } from "@/lib/billing/plans";
import type { BillingPlan } from "@/lib/db/types";

/**
 * The plans side by side, row by row.
 *
 * The cards above sell each plan on its own terms; this answers the question
 * they cannot — what is actually different between Pro and Plus. Every
 * number is read from the plan definitions, so the table cannot drift from
 * what the app enforces, which is the usual way a pricing page starts lying.
 *
 * Deliberately eight rows and not thirty. There are only eight things that
 * genuinely differ, and padding the list out would make a simple product look
 * like it needs studying.
 */
export const COLUMNS: BillingPlan[] = ["free", ...SELF_SERVE_PLANS];

export type Cell = string | boolean;

export const ROWS: Array<{ label: string; note?: string; value: (p: PlanDefinition) => Cell }> = [
  {
    label: "Emails sorted",
    note: "Every message we file, send to review, or decide to leave alone",
    value: (p) => {
      if (p.limits.emailsLifetime !== null) return `${p.limits.emailsLifetime} once`;
      if (p.limits.emailsPerPeriod === null) return "Agreed with you";
      const count = p.limits.emailsPerPeriod.toLocaleString();
      return p.perSeat ? `${count} a month per seat` : `${count} a month`;
    },
  },
  {
    label: "Catch-up on arrival",
    // The window on its own reads as a promise to file every message in it.
    // A very busy mailbox stops at the cap, and saying so here is cheaper
    // than somebody discovering it.
    note: `How far back it sorts when you connect, up to ${CATCH_UP_CAP.toLocaleString()} emails`,
    value: (p) => `${p.limits.backfillWindowDays} days`,
  },
  {
    label: "Mailboxes",
    // The ceiling is a real enforced number, so it is shown as one rather
    // than as "as many as you like", which is a promise with no limit in it.
    value: (p) => `Up to ${p.limits.mailboxes.toLocaleString()}`,
  },
  {
    label: "Folders",
    value: (p) =>
      p.limits.maxFolders === null ? "As many as you like" : String(p.limits.maxFolders),
  },
  {
    label: "Ask Mailsort messages",
    note: "Describing folder and rule changes in plain English",
    value: (p) =>
      p.limits.aiRequestsLifetime !== null
        ? `${p.limits.aiRequestsLifetime} total`
        : p.limits.aiRequestsPerPeriod === null
          ? "Agreed with you"
          : `${p.limits.aiRequestsPerPeriod} a month${p.perSeat ? " per seat" : ""}`,
  },
  {
    label: "People",
    value: (p) =>
      p.limits.teamMembers <= 1 ? "Just you" : `Up to ${p.limits.teamMembers}`,
  },
  {
    label: "Shared mailboxes",
    note: "info@, billing@, support@",
    value: (p) => p.limits.sharedMailboxes,
  },
  {
    label: "Rules across the team",
    value: (p) => p.limits.orgRules,
  },
  {
    label: "Roles",
    note: "Owner, admin and member",
    value: (p) => p.limits.teamMembers > 1,
  },
];

export function Value({ cell }: { cell: Cell }) {
  if (cell === true) {
    return <Check className="text-primary mx-auto size-4" aria-label="Included" />;
  }
  if (cell === false) {
    return (
      <Minus
        className="text-muted-foreground mx-auto size-4"
        aria-label="Not included"
      />
    );
  }
  return <span className="tabular-nums">{cell}</span>;
}

export function PlanComparison() {
  return (
    <section aria-labelledby="compare-title" className="pb-16 sm:pb-24">
      <div className="mx-auto w-full max-w-page px-5 sm:px-8">
        <h2 id="compare-title" className="text-xl font-semibold tracking-tight">
          Compare every limit
        </h2>
        <p className="text-muted-foreground mt-1 mb-6 max-w-2xl text-sm text-pretty">
          Side by side, straight from what the app enforces. Nothing is hidden
          behind a sales call except Enterprise.
        </p>

        {/* Tables are the one thing allowed to scroll sideways on a phone. */}
        <div
          className="bg-card border-border shadow-card overflow-x-auto rounded-2xl border"
          data-scroll-x
          tabIndex={0}
          aria-labelledby="compare-title"
        >
          <table className="w-full min-w-xl border-collapse text-sm">
            <caption className="sr-only">
              Mailsort plan limits compared across Free, Pro, Plus and Team
            </caption>
            <thead>
              <tr className="border-border border-b">
                <th scope="col" className="w-2/5 px-5 py-4 text-left font-medium">
                  <span className="sr-only">Feature</span>
                </th>
                {COLUMNS.map((id) => (
                  <th key={id} scope="col" className="px-3 py-4 text-center font-semibold">
                    {PLANS[id].name}
                    <span className="text-muted-foreground block text-xs font-normal tabular-nums">
                      {PLANS[id].monthlyCents === null
                        ? "Free"
                        : `$${(PLANS[id].monthlyCents! / 100).toFixed(2)}${
                            PLANS[id].perSeat ? "/seat" : ""
                          }/mo`}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.label} className="border-border border-b last:border-0">
                  <th scope="row" className="px-5 py-3.5 text-left font-normal">
                    {row.label}
                    {row.note ? (
                      <span className="text-muted-foreground block text-xs text-pretty">
                        {row.note}
                      </span>
                    ) : null}
                  </th>
                  {COLUMNS.map((id) => (
                    <td
                      key={id}
                      className={`px-3 py-3.5 text-center ${id === "pro" ? "bg-accent/40" : ""}`}
                    >
                      <Value cell={row.value(PLANS[id])} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
