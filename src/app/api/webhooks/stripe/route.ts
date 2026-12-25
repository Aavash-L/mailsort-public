import { NextResponse } from "next/server";
import type Stripe from "stripe";
import {
  billingFor,
  isBillingConfigured,
  orgForCustomer,
  resetUsage,
  stripe,
  syncSubscription,
  webhookSecret,
} from "@/lib/billing/stripe";
import { startRenewalCatchUp } from "@/lib/billing/renewal";
import { createAdminSupabase } from "@/lib/supabase/admin";

/**
 * Stripe's webhook. The signature check is the whole security model here —
 * anyone can POST this URL — so an unverified body is never parsed.
 */
export async function POST(request: Request) {
  if (!isBillingConfigured()) {
    return NextResponse.json({ error: "billing not configured" }, { status: 503 });
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "unsigned" }, { status: 400 });
  }

  // The raw body, byte for byte: any reserialisation invalidates the signature.
  const payload = await request.text();

  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, signature, webhookSecret());
  } catch (error) {
    console.error(
      "[stripe] signature check failed",
      error instanceof Error ? error.message : error,
    );
    return NextResponse.json({ error: "bad signature" }, { status: 400 });
  }

  /**
   * Stripe retries, and it does not promise order. Claiming the event id
   * first means a redelivered invoice.paid cannot refill an allowance twice,
   * and a redelivered subscription update cannot restore an entitlement that
   * has since changed. A claim that cannot be made is acknowledged, not
   * retried: the first delivery already did the work.
   */
  const { data: firstDelivery } = await createAdminSupabase().rpc("claim_stripe_event", {
    p_id: event.id,
    p_type: event.type,
  });
  if (firstDelivery === false) {
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await syncSubscription(event.data.object);
        break;

      case "checkout.session.completed": {
        const session = event.data.object;
        // Re-read the subscription rather than trusting the session: the
        // subscription object is what syncSubscription is written against.
        if (typeof session.subscription === "string") {
          const subscription = await stripe().subscriptions.retrieve(
            session.subscription,
            { expand: ["items"] },
          );
          await syncSubscription(subscription);
        }
        break;
      }

      case "invoice.paid": {
        // A new period means a fresh allowance, and mail that was left in the
        // inbox while sorting was paused is worth catching up on.
        const invoice = event.data.object;
        const customerId =
          typeof invoice.customer === "string"
            ? invoice.customer
            : invoice.customer?.id;
        if (customerId) {
          const org = await orgForCustomer(customerId);
          if (org) {
            const { wasExhausted } = await resetUsage(org.id);
            if (wasExhausted) {
              const billing = await billingFor(org.id);
              await startRenewalCatchUp({
                orgId: org.id,
                plan: billing?.plan ?? "free",
                pausedSince: billing?.usage_period_start
                  ? new Date(billing.usage_period_start)
                  : null,
              });
            }
          }
        }
        break;
      }

      default:
        // Everything else is acknowledged and ignored; Stripe sends a lot.
        break;
    }
  } catch (error) {
    console.error("[stripe] handler failed", event.type, error);
    // 500 so Stripe retries: dropping a subscription change silently would
    // leave someone paying for a plan they do not have.
    return NextResponse.json({ error: "handler failed" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
