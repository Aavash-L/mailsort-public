import { BRAND } from "@/lib/brand";
import { SiteHeader } from "@/components/session-aware-nav";
import { SiteFooter } from "@/components/site-footer";
import { Alert, AlertDescription } from "@/components/ui/alert";

export default function LegalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />

      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
        <Alert className="mb-10">
          <AlertDescription className="text-pretty">
            <strong>Draft, not legal advice.</strong> These pages describe
            accurately what {BRAND.name} does with your data, but they have not
            been reviewed by a lawyer. Have them reviewed before relying on them
            commercially.
          </AlertDescription>
        </Alert>

        <article className="prose-legal space-y-6">{children}</article>
      </main>

      <SiteFooter />
    </div>
  );
}
