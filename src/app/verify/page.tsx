import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { isVerified } from "@/lib/signup/gate";
import { VerifyForm } from "@/components/auth/verify-form";
import { isSafeRedirectPath } from "@/lib/safe-redirect";
import { AuthShell, NextSteps } from "@/components/auth/auth-shell";
import { CODE_TTL_MINUTES } from "@/lib/signup/codes";

export const metadata = { title: "Check your email", robots: { index: false } };

const STEPS = [
  { title: "Create your account", body: "Done." },
  {
    title: "Confirm your email",
    body: "The next step connects a real mailbox, so the address is checked first.",
  },
  {
    title: "Connect a mailbox",
    body: "Outlook and Microsoft 365 are available now. Gmail is in limited beta.",
  },
  {
    title: "Review and approve your folders",
    body: "Nothing is moved until you approve the plan.",
  },
];

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const { next } = await searchParams;
  const destination = isSafeRedirectPath(next) ? next : "/app";

  // Nothing to do here once the address is proven.
  if (await isVerified(user.id)) redirect(destination);

  return (
    <AuthShell
      title="Check your email"
      description={
        <>
          We sent a six-digit code to{" "}
          <span className="text-foreground font-medium">{user.email}</span>. It
          expires in {CODE_TTL_MINUTES} minutes.
        </>
      }
      aside={<NextSteps title="Almost there" steps={STEPS} current={1} />}
      footer={
        <p className="text-muted-foreground text-xs leading-relaxed text-pretty">
          Connecting a mailbox starts a read-only look at recent senders and
          subjects. Nothing is moved until you approve a plan.
        </p>
      }
    >
      <VerifyForm email={user.email} next={destination} />
    </AuthShell>
  );
}
