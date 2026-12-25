import "server-only";

import { Resend } from "resend";
import { BRAND } from "@/lib/brand";

/**
 * Sending mail.
 *
 * Degrades to a log line when RESEND_API_KEY is unset, so local development
 * and tests never need a key and never post to anyone. A failure to send is
 * reported, not thrown: an operational alert that cannot go out must not take
 * down the sign-in it was warning about.
 */

let client: Resend | null = null;

export function isEmailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY && !!process.env.EMAIL_FROM;
}

function resend(): Resend {
  if (!client) client = new Resend(process.env.RESEND_API_KEY!);
  return client;
}

export interface Message {
  to: string;
  subject: string;
  /** Plain text. Every message we send is short enough not to need markup. */
  text: string;
}

export async function sendEmail(message: Message): Promise<boolean> {
  if (!isEmailConfigured()) {
    console.log(
      `[email] not configured; would send to ${message.to}: ${message.subject}`,
    );
    return false;
  }

  try {
    const { error } = await resend().emails.send({
      from: process.env.EMAIL_FROM!,
      to: message.to,
      replyTo: BRAND.supportEmail,
      subject: message.subject,
      text: message.text,
    });
    if (error) {
      console.error("[email] send failed", error.message);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[email] send threw", error);
    return false;
  }
}

/** Where operational warnings go. Falls back to the first admin address. */
export function operatorAddress(): string | null {
  const explicit = process.env.ADMIN_ALERT_EMAIL?.trim();
  if (explicit) return explicit;
  return adminEmails()[0] ?? null;
}

/** Addresses allowed into /admin, and the default target for alerts. */
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminAddress(email: string | null | undefined): boolean {
  if (!email) return false;
  return adminEmails().includes(email.toLowerCase());
}
