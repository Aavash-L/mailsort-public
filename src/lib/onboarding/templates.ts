import type { OrganizationPlan } from "./plan";

/**
 * Starting points, not answers. The onboarding chat picks the closest one for
 * the mailbox it just scanned and then reshapes it around what it actually
 * found, so nobody gets a folder for a kind of mail they never receive.
 */

export type TemplateId = "personal" | "creator" | "accountant" | "business";

export interface Template {
  id: TemplateId;
  label: string;
  blurb: string;
  plan: OrganizationPlan;
}

function plan(
  template: TemplateId,
  summary: string,
  folders: Array<[string, string]>,
): OrganizationPlan {
  return {
    version: 1,
    template,
    summary,
    folders: folders.map(([path, description]) => ({
      path,
      description,
      examples: [],
      // A template is a starting point, so nothing in it exists yet.
      existing: false,
    })),
    rules: [],
    review_folder: "Review",
  };
}

export const TEMPLATES: Record<TemplateId, Template> = {
  personal: {
    id: "personal",
    label: "Personal",
    blurb: "Receipts, travel, bills and newsletters, out of the way.",
    plan: plan("personal", "A quiet inbox: the things you need to keep, filed where you would look for them.", [
      ["Receipts", "Order confirmations, purchases and payment receipts"],
      ["Travel", "Flights, hotels, bookings and itineraries"],
      ["Bills", "Utilities, subscriptions and anything recurring"],
      ["Newsletters", "Mailing lists and things you subscribed to"],
      ["Personal", "Mail from real people you know"],
    ]),
  },

  creator: {
    id: "creator",
    label: "Creator",
    blurb: "Brand deals and collabs separated from fan mail and scams.",
    plan: plan("creator", "Money and opportunities up front; fan mail and the obvious scams kept out of the way.", [
      ["Brand Deals", "Sponsorship offers and paid partnership outreach"],
      ["Collabs", "Other creators proposing something together"],
      ["Payments", "Invoices, payouts and platform earnings"],
      ["Fan Mail", "Messages from your audience"],
      ["Scams", "Bad-faith outreach and obvious phishing. Nothing is deleted."],
      ["Newsletters", "Mailing lists and industry reading"],
    ]),
  },

  accountant: {
    id: "accountant",
    label: "Accountant",
    blurb: "A folder per client, plus tax notices and documents.",
    plan: plan("accountant", "Client work separated by client, with anything time-sensitive from a tax authority kept apart.", [
      ["Clients", "One folder per client underneath this"],
      ["Tax Notices", "Correspondence from tax authorities — usually time-sensitive"],
      ["Documents", "Statements, filings and signed paperwork"],
      ["Software", "Accounting tools, licences and platform notices"],
      ["Newsletters", "Industry reading and regulatory updates"],
    ]),
  },

  business: {
    id: "business",
    label: "Business",
    blurb: "Clients, vendors, invoices and internal mail.",
    plan: plan("business", "Outside money in one place, outgoing money in another, and internal chatter apart from both.", [
      ["Clients", "One folder per client underneath this"],
      ["Vendors", "Suppliers and the services you pay for"],
      ["Invoices", "Bills you have sent and bills you have received"],
      ["Internal", "Mail from your own team"],
      ["Recruiting", "Applicants, recruiters and hiring tools"],
      ["Newsletters", "Industry reading and product updates"],
    ]),
  },
};

export const TEMPLATE_LIST: Template[] = Object.values(TEMPLATES);

export function templateById(id: string): Template | null {
  return TEMPLATES[id as TemplateId] ?? null;
}

/**
 * A cheap first guess from sender domains alone, used to seed the chat and to
 * give the user something on screen before the model has answered.
 */
export function guessTemplate(domains: string[]): TemplateId {
  const joined = domains.join(" ").toLowerCase();
  const hits = (patterns: string[]) =>
    patterns.filter((p) => joined.includes(p)).length;

  const creator = hits([
    "youtube", "tiktok", "instagram", "patreon", "twitch", "substack",
    "shopify", "linktr", "beacons", "kajabi",
  ]);
  const business = hits([
    "stripe", "quickbooks", "xero", "slack", "atlassian", "salesforce",
    "hubspot", "docusign", "gusto",
  ]);
  const accountant = hits(["irs.gov", "hmrc", "taxact", "drakesoftware", "wolterskluwer"]);

  if (accountant > 0) return "accountant";
  if (creator >= 2 && creator > business) return "creator";
  if (business >= 2) return "business";
  return "personal";
}
