"use client";

/**
 * The public pages are prerendered, so a year computed on the server is the
 * year of the last deploy. The browser corrects it on load; the server value
 * is what a crawler sees, and it is right for all but a deploy-less January.
 */
export function CurrentYear() {
  return <span suppressHydrationWarning>{new Date().getFullYear()}</span>;
}
