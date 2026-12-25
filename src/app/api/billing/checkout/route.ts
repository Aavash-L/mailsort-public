import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorizeOrg } from "@/lib/orgs/guard";
import { failure } from "@/lib/api";
import {
  changeSubscriptionPlan,
  createCheckoutSession,
  billingFor,
  isBillingConfigured,
} from "@/lib/billing/stripe";

const bodySchema = z.object({
  orgId: z.string().uuid(),
  // Enterprise is signed for, not clicked through.
  plan: z.enum(["pro", "creator", "team"]),
  seats: z.number().int().min(1).max(100).optional(),
  interval: z.enum(["monthly", "annual"]).optional(),
});

/**
 * Picking a plan. Which Stripe flow that means is decided here rather than in
 * the browser: the billing row is the only thing that knows whether this org
 * already pays us, and a client that guesses wrong bills someone twice.
 */
export async function POST(request: NextRequest) {
  if (!isBillingConfigured()) {
    return NextResponse.json(
      { error: "Billing is not set up on this deployment yet." },
      { status: 503 },
    );
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "unknown plan" }, { status: 400 });
  }

  // Only an owner can commit the workspace to a bill.
  const auth = await authorizeOrg(parsed.data.orgId, "owner", request);
  if (auth instanceof NextResponse) return auth;

  try {
    const billing = await billingFor(parsed.data.orgId);

    // Already paying: move the existing subscription, so Stripe prorates the
    // difference instead of starting a second one alongside it.
    if (billing?.stripe_subscription_id) {
      const result = await changeSubscriptionPlan({
        orgId: parsed.data.orgId,
        plan: parsed.data.plan,
        seats: parsed.data.seats,
        interval: parsed.data.interval,
      });
      if ("error" in result) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ changed: true, plan: result.plan });
    }

    const result = await createCheckoutSession({
      orgId: parsed.data.orgId,
      plan: parsed.data.plan,
      userEmail: auth.user.email,
      seats: parsed.data.seats,
      interval: parsed.data.interval,
    });
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return failure(error, "Could not start checkout");
  }
}
