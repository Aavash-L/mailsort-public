import { NextResponse } from "next/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { serverEnv } from "@/lib/env";
import { inngest, mailboxChanged } from "@/inngest/client";
import { mailboxByAddress } from "@/lib/sorting/delta";

/**
 * Gmail push, delivered by Pub/Sub.
 *
 * This endpoint does no work beyond identifying the mailbox and publishing an
 * event. Pub/Sub redelivers anything it does not get a prompt 2xx for, so
 * classifying inline would turn one slow model call into a retry storm.
 */

const envelopeSchema = z.object({
  message: z.object({
    data: z.string().optional(),
    messageId: z.string().optional(),
  }),
  subscription: z.string().optional(),
});

const payloadSchema = z.object({
  emailAddress: z.string().email(),
  historyId: z.union([z.string(), z.number()]).optional(),
});

const googleJwks = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
);

export async function POST(request: Request) {
  if (!(await isFromGoogle(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const envelope = envelopeSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!envelope.success || !envelope.data.message.data) {
    // Malformed: 204 rather than an error, so Pub/Sub stops redelivering
    // something that will never parse.
    return new NextResponse(null, { status: 204 });
  }

  const decoded = payloadSchema.safeParse(
    safeJson(Buffer.from(envelope.data.message.data, "base64").toString("utf8")),
  );
  if (!decoded.success) return new NextResponse(null, { status: 204 });

  const mailbox = await mailboxByAddress(decoded.data.emailAddress);
  if (!mailbox) {
    // A disconnected mailbox still has a live watch until it expires. Ack it
    // so Pub/Sub gives up rather than retrying forever.
    return new NextResponse(null, { status: 204 });
  }

  await inngest.send(
    mailboxChanged.create({ mailboxId: mailbox.id, reason: "webhook" }),
  );

  return new NextResponse(null, { status: 204 });
}

/**
 * Pub/Sub signs push requests with an OIDC token when the subscription is
 * configured with a service account. A shared secret is the fallback for
 * local development, where the tunnel URL will not match any audience.
 */
async function isFromGoogle(request: Request): Promise<boolean> {
  const env = serverEnv();

  const secret = env.WEBHOOK_SECRET;
  // Plain Request rather than NextRequest: webhook handlers have no business
  // depending on the framework, and it makes them directly testable.
  const provided = new URL(request.url).searchParams.get("token");
  if (secret && provided && timingSafeEqual(provided, secret)) return true;

  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return false;

  try {
    const { payload } = await jwtVerify(
      authorization.slice(7),
      googleJwks,
      { issuer: "https://accounts.google.com" },
    );
    // The audience is our own endpoint, set when the push subscription was
    // created. Accept the configured app URL in either form.
    const base = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    return audience.some(
      (value) =>
        typeof value === "string" &&
        (value === base || value.startsWith(`${base}/api/webhooks/google`)),
    );
  } catch {
    return false;
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
