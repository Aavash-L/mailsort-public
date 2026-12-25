import { defineCloudflareConfig } from "@opennextjs/cloudflare";

/**
 * Cloudflare rather than Vercel, because Vercel's Hobby plan is
 * non-commercial only and this charges money. Workers' free tier permits
 * commercial use.
 *
 * No incremental cache is configured: every page here is either static or
 * per-user dynamic, so there is nothing worth caching between requests that
 * would not also leak between accounts.
 */
export default defineCloudflareConfig();
