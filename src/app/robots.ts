import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://getmailsort.com";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Behind a sign-in, or meaningless without one.
      disallow: ["/app", "/admin", "/api/", "/invite/", "/verify"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
