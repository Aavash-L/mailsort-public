import { Check } from "lucide-react";
import { PLANS } from "@/lib/billing/plans";

/**
 * What a team workspace actually is.
 *
 * "Team" is the plan people understand least — they read it as "the same
 * product, billed for more people", which is worth nothing to them. It is
 * really a second, shared workspace: shared mailboxes like info@, one set of
 * rules everybody's mail obeys, and one bill. Said once, here, so the landing
 * page, the billing page and the team page cannot drift apart on it.
 */

export const TEAM_POINTS: Array<{ title: string; body: string }> = [
  {
    title: "Shared mailboxes, sorted once",
    body:
      "info@, billing@, support@ — the addresses several people watch and " +
      "nobody owns. Mailsort files them the same way every time, so the " +
      "person who opens it next is not starting from a pile.",
  },
  {
    title: "One structure, not one per person",
    body:
      "Agree the folders once and everyone's mail lands in the same places. " +
      "New hires inherit it on day one instead of inventing their own.",
  },
  {
    title: "Rules that apply to everybody",
    body:
      "\"Anything from a client domain goes to Clients\" is written once by " +
      "an admin and holds across the workspace. People can still add their " +
      "own on top.",
  },
  {
    title: "Roles that match how work actually splits",
    body:
      "Owners handle the bill. Admins run the mailboxes and the rules. " +
      "Members sort their own mail and help with the shared boxes.",
  },
  {
    title: "One invoice, one place to cancel",
    body:
      "Per seat, added and removed as people join and leave, instead of five " +
      "personal subscriptions on five personal cards.",
  },
];

/**
 * The objection that decides the sale. A team workspace is separate from the
 * personal one, and neither we nor an admin can read a message — but an admin
 * can see where mail was filed. Saying so plainly beats being found out.
 */
export const TEAM_PRIVACY =
  "Your personal workspace stays yours — nobody on a team can see it. Inside " +
  "a team workspace, admins can see which folder a message was filed into, " +
  "but not what it says: Mailsort never stores the contents of an email, so " +
  "there is nothing there for anyone to read.";

export function TeamsExplainer() {
  const team = PLANS.team;
  const monthly = ((team.monthlyCents ?? 0) / 100).toFixed(2);

  return (
    <section
      id="teams"
      aria-labelledby="teams-title"
      className="bg-card border-border scroll-mt-20 border-y py-16 sm:py-24"
    >
      <div className="mx-auto grid w-full max-w-page gap-12 px-5 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-20">
        <div>
          <p className="text-primary mb-3 text-sm font-medium">Teams</p>
          <h2
            id="teams-title"
            className="text-[2rem] leading-[1.1] font-semibold tracking-[-0.025em] text-balance sm:text-[2.5rem]"
          >
            A shared workspace, not just more seats.
          </h2>
          <p className="text-muted-foreground mt-4 text-[1.0625rem] leading-relaxed text-pretty">
            Its own folders, its own rules, and the mailboxes nobody owns
            personally. ${monthly} per person per month.
          </p>
          <p className="text-muted-foreground border-primary/40 mt-8 border-l-2 pl-4 text-sm leading-relaxed text-pretty">
            {TEAM_PRIVACY}
          </p>
        </div>

        <ul className="grid gap-x-8 gap-y-7 sm:grid-cols-2">
          {TEAM_POINTS.map((point) => (
            <li key={point.title}>
              <p className="flex items-center gap-2 font-medium">
                <Check className="text-primary size-4 shrink-0" />
                {point.title}
              </p>
              <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed text-pretty">
                {point.body}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** The same thing, condensed, for inside the app. */
export function TeamsExplainerCompact() {
  return (
    <div className="space-y-3">
      <ul className="space-y-2 text-sm">
        {TEAM_POINTS.map((point) => (
          <li key={point.title} className="flex gap-2">
            <Check className="text-primary mt-0.5 size-3.5 shrink-0" />
            <span className="text-pretty">
              <span className="font-medium">{point.title}.</span>{" "}
              <span className="text-muted-foreground">{point.body}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs text-pretty">
        {TEAM_PRIVACY}
      </p>
    </div>
  );
}
