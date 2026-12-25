import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { inngest, mailboxChanged } from "@/inngest/client";
import type { ProviderSubscription } from "@/lib/db/types";

/**
 * Microsoft Graph change notifications.
 *
 * Like the Gmail endpoint, this only publishes an event. Graph gives a
 * notification three seconds before it counts as failed, and enough failures
 * make it drop the subscription entirely.
 */

const notificationSchema = z.object({
  value: z.array(
    z.object({
      subscriptionId: z.string(),
      clientState: z.string().optional(),
      resource: z.string().optional(),
      changeType: z.string().optional(),
    }),
  ),
});

export async function POST(request: Request) {
  /**
   * Subscription handshake: Graph calls the endpoint with a validationToken
   * and expects it echoed back as plain text within ten seconds, before any
   * subscription exists to authenticate against.
   */
  const validationToken = new URL(request.url).searchParams.get("validationToken");
  if (validationToken) {
    return new NextResponse(validationToken, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  const parsed = notificationSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    // Acknowledge anyway: a malformed body will never parse on a retry.
    return new NextResponse(null, { status: 202 });
  }

  const db = createAdminSupabase();
  const mailboxIds = new Set<string>();

  for (const notification of parsed.data.value) {
    const { data: subscription } = await db
      .from("provider_subscriptions")
      .select("*")
      .eq("subscription_id", notification.subscriptionId)
      .maybeSingle<ProviderSubscription>();

    // clientState is the shared secret that proves this came from the
    // subscription we created, rather than anyone who learned the URL.
    if (!subscription) continue;
    if (
      subscription.client_state &&
      notification.clientState !== subscription.client_state
    ) {
      console.warn(
        "[webhook/microsoft] clientState mismatch",
        notification.subscriptionId,
      );
      continue;
    }

    mailboxIds.add(subscription.mailbox_id);
  }

  if (mailboxIds.size > 0) {
    await inngest.send(
      [...mailboxIds].map((mailboxId) =>
        mailboxChanged.create({ mailboxId, reason: "webhook" }),
      ),
    );
  }

  // Graph wants a 2xx fast; anything slower and it starts counting failures.
  return new NextResponse(null, { status: 202 });
}

/** Graph sends the validation handshake as a GET in some flows. */
export async function GET(request: Request) {
  const validationToken = new URL(request.url).searchParams.get("validationToken");
  if (!validationToken) {
    return NextResponse.json({ error: "missing validationToken" }, { status: 400 });
  }
  return new NextResponse(validationToken, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}
