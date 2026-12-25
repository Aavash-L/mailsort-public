import Link from "next/link";
import { Logo } from "@/components/logo";
import { CurrentYear } from "@/components/current-year";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/theme";

const COLUMNS = [
  {
    title: "Product",
    links: [
      { href: "/#how", label: "How it works" },
      { href: "/#pricing", label: "Pricing" },
      { href: "/#teams", label: "Teams" },
      { href: "/#faq", label: "FAQ" },
    ],
  },
  {
    title: "Providers",
    links: [
      { href: "/sign-up", label: "Outlook and Microsoft 365" },
      { href: "/gmail-beta", label: "Gmail beta" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/help", label: "Help" },
      { href: "/terms", label: "Terms" },
      { href: "/privacy", label: "Privacy" },
    ],
  },
];

/** One footer for every page, so a link fixed here is fixed everywhere. */
export function SiteFooter({
  className,
  disclosure = false,
}: {
  className?: string;
  /** The Google Limited Use statement, which belongs on the public pages. */
  disclosure?: boolean;
}) {
  return (
    <footer className={cn("border-border bg-background border-t", className)}>
      <div className="mx-auto w-full max-w-page space-y-10 px-5 py-12 sm:px-8">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div className="space-y-3">
            <Link
              href="/"
              className="flex w-fit items-center gap-2 text-[0.9375rem] font-semibold tracking-tight"
            >
              <Logo className="size-6" />
              {BRAND.name}
            </Link>
            <p className="text-muted-foreground max-w-xs text-sm text-pretty">
              Email filed into folders you approve. Nothing moves until you
              say so.
            </p>
            <p className="text-muted-foreground text-sm">
              <span className="select-all">{BRAND.supportEmail}</span>{" "}
              <Link
                href="/help"
                className="hover:text-foreground underline-offset-4 hover:underline"
              >
                (help)
              </Link>
            </p>
          </div>

          {COLUMNS.map((column) => (
            <nav key={column.title} aria-label={column.title}>
              <p className="mb-3 text-sm font-medium">{column.title}</p>
              <ul className="space-y-2">
                {column.links.map((link) => (
                  <li key={link.label}>
                    <Link
                      href={link.href}
                      className="text-muted-foreground hover:text-foreground text-sm transition-colors duration-150"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="border-border space-y-4 border-t pt-6">
          {disclosure ? (
            <p className="text-muted-foreground max-w-3xl text-xs leading-relaxed text-pretty">
              {BRAND.name} only labels and moves mail. It never sends, replies
              to or deletes a message, and it never stores message contents or
              attachments. Use of information received from Google APIs follows
              the Google API Services User Data Policy, including the Limited
              Use requirements.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted-foreground text-xs">
              &copy; <CurrentYear /> {BRAND.name}. All rights reserved.
            </p>
            <ThemeToggle />
          </div>
        </div>
      </div>
    </footer>
  );
}
