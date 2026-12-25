/** Single source of truth for the product name. Rename here, nowhere else. */
export const BRAND = {
  name: "Mailsort",
  tagline: "Your inbox, sorted the way you'd sort it.",
  /**
   * The only contact route we publish. Every legal page, error state and
   * footer reads it from here, so swapping it is a one-line change.
   */
  supportEmail: "support@getmailsort.com",
  /** Where enterprise enquiries go until there is a real sales inbox. */
  salesEmail: "sales@getmailsort.com",
  /**
   * Where the business is established. Drives governing law and the courts
   * named in the terms, so change it here rather than in the prose.
   */
  jurisdiction: {
    state: "New Jersey",
    country: "United States",
    courts: "the state and federal courts located in New Jersey",
  },
} as const;
