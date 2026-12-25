import Link from "next/link";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { AuthShell } from "@/components/auth/auth-shell";
import { CODE_TTL_MINUTES } from "@/lib/signup/codes";

export const metadata = {
  title: "Reset your password",
  description: "Get a six-digit code by email and choose a new password.",
};

export default function ForgotPasswordPage() {
  return (
    <AuthShell
      title="Reset your password"
      description={`We'll email you a six-digit code. It expires in ${CODE_TTL_MINUTES} minutes.`}
      footer={
        <p className="text-muted-foreground text-sm">
          <Link href="/sign-in" className="text-foreground font-medium underline underline-offset-4">
            Back to sign in
          </Link>
        </p>
      }
    >
      <ForgotPasswordForm />
    </AuthShell>
  );
}
