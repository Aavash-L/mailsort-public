"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/logo";
import { createClient } from "@/lib/supabase/client";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/**
 * Where the marketing pages point. Absolute paths, so the same list works
 * from /terms as it does from the homepage. Three in the bar; Teams and the
 * Gmail beta are one tap further, in the phone menu, the footer and beside
 * the pricing and provider copy that raises them.
 */
const LINKS = [
  { href: "/#how", label: "How it works" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
];

const MORE_LINKS = [
  { href: "/#teams", label: "Teams" },
  { href: "/gmail-beta", label: "Gmail beta" },
];

/**
 * The public pages are static, so they cannot know on the server whether the
 * reader is signed in. Checking in the browser keeps them static while still
 * sending a signed-in person to the app rather than to a marketing page with
 * a "Sign in" button — which reads as having been logged out.
 */
export function useSignedIn(): boolean | null {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) setSignedIn(!!data.session);
    });

    // Signing out in another tab should update this one.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!cancelled) setSignedIn(!!session);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  return signedIn;
}

/**
 * The one header every public page shares. Sticky, and only gains a hairline
 * once the page has scrolled, so the hero starts on clean paper.
 */
export function SiteHeader({ className }: { className?: string }) {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={cn(
        "sticky top-0 z-40 border-b transition-[background-color,border-color,box-shadow] duration-200 ease-calm",
        scrolled
          ? "bg-background/90 border-border shadow-[0_1px_0_rgb(24_27_25/0.02)] backdrop-blur-md"
          : "bg-background border-transparent",
        className,
      )}
    >
      <div className="mx-auto w-full max-w-page px-5 py-3 sm:px-8">
        <SessionAwareNav />
      </div>
    </header>
  );
}

export function SessionAwareNav() {
  const signedIn = useSignedIn();
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  // A tap on a link navigates; the menu should not still be open over the
  // page it lands on. Keyed on the path so an in-page anchor closes it too.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const menuLink =
    "hover:bg-muted text-foreground block rounded-lg px-3 py-3 text-[0.9375rem] transition-colors duration-150";

  return (
    <div className="relative">
      <div className="flex h-10 items-center gap-8">
        <Link
          href={signedIn ? "/app" : "/"}
          className="flex shrink-0 items-center gap-2 text-[0.9375rem] font-semibold tracking-tight"
          aria-label={`${BRAND.name} home`}
        >
          <Logo className="size-6" />
          {BRAND.name}
        </Link>

        <nav aria-label="Main" className="hidden gap-1 text-sm md:flex">
          {LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="text-muted-foreground hover:text-foreground rounded-md px-2.5 py-1.5 transition-colors duration-150"
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1.5">
          {/* Render nothing until we know, rather than flashing the wrong one. */}
          {signedIn === null ? (
            <span className="block h-9 w-28" aria-hidden="true" />
          ) : signedIn ? (
            <Button nativeButton={false} render={<Link href="/app" />}>
              Open {BRAND.name}
              <ArrowRight data-icon="inline-end" />
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                className="hidden sm:inline-flex"
                nativeButton={false}
                render={<Link href="/sign-in" />}
              >
                Sign in
              </Button>
              <Button
                nativeButton={false}
                data-cta="header"
                render={<Link href="/sign-up" />}
              >
                Start free
              </Button>
            </>
          )}

          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X /> : <Menu />}
          </Button>
        </div>
      </div>

      {open ? (
        <nav
          id="mobile-menu"
          aria-label="Main"
          className="bg-card border-border shadow-lift ms-fade-in absolute inset-x-0 top-full z-50 mt-3 rounded-2xl border p-2 md:hidden"
        >
          {[...LINKS, ...MORE_LINKS].map((link) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={() => setOpen(false)}
              className={menuLink}
            >
              {link.label}
            </Link>
          ))}
          {signedIn ? null : (
            <>
              <div className="bg-border mx-3 my-1 h-px" />
              <Link
                href="/sign-in"
                onClick={() => setOpen(false)}
                className={menuLink}
              >
                Sign in
              </Link>
            </>
          )}
        </nav>
      ) : null}
    </div>
  );
}

/**
 * The main call to action, which should say "carry on" rather than "start
 * over" to someone who already has a mailbox connected.
 */
export function SessionAwareCta({
  signedOutLabel,
  // The main call to action is for people who do not have an account yet;
  // sending them to a sign-in page is a step they have to undo.
  signedOutHref = "/sign-up",
  signedInLabel = `Open ${BRAND.name}`,
  signedInHref = "/app",
  placement,
  size = "xl",
  variant = "default",
  className,
  icon = true,
}: {
  signedOutLabel: string;
  signedOutHref?: string;
  signedInLabel?: string;
  signedInHref?: string;
  /**
   * Where on the page this button sits. Rendered as data-cta so a funnel
   * tool can attribute clicks without anyone editing markup again.
   */
  placement?: string;
  size?: "default" | "lg" | "xl";
  variant?: "default" | "outline";
  className?: string;
  icon?: boolean;
}) {
  const signedIn = useSignedIn();

  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      nativeButton={false}
      data-cta={placement}
      render={<Link href={signedIn ? signedInHref : signedOutHref} />}
    >
      {signedIn ? signedInLabel : signedOutLabel}
      {icon ? <ArrowRight data-icon="inline-end" /> : null}
    </Button>
  );
}
