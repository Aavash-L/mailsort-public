/**
 * Throwaway-mail domains.
 *
 * Not a security control — the list is always out of date and anyone
 * determined will route around it. It exists because Google's hundred is
 * finite, and a signup from a ten-minute address is one that will never
 * become a customer but can still spend a slot.
 */
const DISPOSABLE = new Set([
  "0-mail.com", "10minutemail.com", "20minutemail.com", "33mail.com",
  "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "grr.la",
  "mailinator.com", "mailinator.net", "trashmail.com", "trashmail.net",
  "yopmail.com", "yopmail.fr", "temp-mail.org", "tempmail.com",
  "tempmailo.com", "throwawaymail.com", "getnada.com", "nada.email",
  "dispostable.com", "fakeinbox.com", "maildrop.cc", "mailnesia.com",
  "mintemail.com", "mytemp.email", "spamgourmet.com", "spam4.me",
  "tempr.email", "discard.email", "emailondeck.com", "moakt.com",
  "tempmail.net", "burnermail.io", "anonaddy.me", "mailsac.com",
  "inboxkitten.com", "harakirimail.com", "tmpmail.org", "linshiyouxiang.net",
]);

export function isDisposableEmail(email: string): boolean {
  const domain = email.split("@")[1]?.toLowerCase().trim();
  if (!domain) return true;
  if (DISPOSABLE.has(domain)) return true;
  // Subdomains of a listed host: mail.guerrillamail.com and friends.
  return [...DISPOSABLE].some((bad) => domain.endsWith(`.${bad}`));
}
