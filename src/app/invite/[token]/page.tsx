import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { acceptInvitation } from "@/lib/orgs/team";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { BRAND } from "@/lib/brand";

export const metadata = { title: "Join a team", robots: { index: false } };

/**
 * Accepting is a POST, not a GET, so a link preview or a mail scanner cannot
 * silently join someone to a team by fetching the URL.
 */
export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const { error } = await searchParams;
  const user = await getSessionUser();

  if (!user) {
    redirect(`/sign-in?next=${encodeURIComponent(`/invite/${token}`)}`);
  }

  async function accept() {
    "use server";
    const result = await acceptInvitation(token);
    if ("error" in result) {
      redirect(`/invite/${token}?error=${encodeURIComponent(result.error)}`);
    }
    redirect(`/app?org=${result.orgId}`);
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <h1 className="text-xl font-semibold tracking-tight">
          You&apos;ve been invited to a team
        </h1>
        <p className="text-muted-foreground text-sm text-pretty">
          Joining lets you share {BRAND.name} folders and rules with your
          colleagues. Your own mailboxes stay yours.
        </p>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn&apos;t join</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <form action={accept}>
        <Button type="submit" size="lg" className="w-full">
          Join as {user.email}
        </Button>
      </form>

      <Button variant="ghost" nativeButton={false} render={<Link href="/app" />}>
        Not now
      </Button>
    </main>
  );
}
