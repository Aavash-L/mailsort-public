import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://getmailsort.com";

/** The public pages, and only those. */
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/sign-up", "/sign-in", "/help", "/gmail-beta", "/terms", "/privacy"].map(
    (path) => ({
      url: `${SITE_URL}${path}`,
      changeFrequency: path === "/" ? "weekly" : "monthly",
      priority: path === "/" ? 1 : 0.5,
    }),
  );
}
