import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/session-aware-nav";
import { SiteFooter } from "@/components/site-footer";
import { BRAND } from "@/lib/brand";
import { DocumentTitle } from "@/components/document-title";

/**
 * Reached by strangers from a mistyped link as often as by users, so it
 * offers both doors rather than assuming a session.
 */
export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col">
      <DocumentTitle title={`Page not found · ${BRAND.name}`} />

      <SiteHeader />

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-6 py-16">
        <div className="space-y-3">
          <p className="text-muted-foreground font-mono text-sm">404</p>
          <h1 className="text-3xl font-semibold tracking-tight text-balance">
            There&apos;s nothing here
          </h1>
          <p className="text-muted-foreground text-pretty">
            That page doesn&apos;t exist, or it isn&apos;t yours to see. If a
            link brought you here, let us know at{" "}
            <a
              href={`mailto:${BRAND.supportEmail}`}
              className="text-foreground underline underline-offset-4"
            >
              {BRAND.supportEmail}
            </a>
            .
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button nativeButton={false} render={<Link href="/" />}>
            Go to the homepage
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/app" />}
          >
            Open your mailboxes
          </Button>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
