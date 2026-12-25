import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { notifyNeedsReauth } from "@/lib/mailboxes/notify";
import { adapterForMailbox } from "@/lib/providers";
import { ProviderError } from "@/lib/providers/errors";
import { serverEnv } from "@/lib/env";
import { randomToken } from "@/lib/oauth/pkce";
import type { DeltaCursor, SubscriptionInfo } from "@/lib/providers/types";
import type { Json, Mailbox, ProviderSubscription } from "@/lib/db/types";

/**
 * Push subscriptions are perishable — Gmail's watch lasts seven days, Graph's
 * just under three — so they are renewed on a cron well before expiry, and a
 * delta sweep runs regardless to catch anything a missed notification lost.
 */

/** Renew this far ahead of expiry, so one failed run is not fatal. */
export const RENEW_BEFORE_MS = 24 * 60 * 60 * 1000;

export function webhookUrl(provider: "gmail" | "outlook"): string {
  const base = serverEnv().NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  return `${base}/api/webhooks/${provider === "gmail" ? "google" : "microsoft"}`;
}

export async function ensureSubscription(
  mailbox: Mailbox,
): Promise<ProviderSubscription | null> {
  // IMAP has no push; the poller watches the inbox and keeps its own cursor.
  if (mailbox.provider === "imap") return null;

  const db = createAdminSupabase();
  const adapter = adapterForMailbox(mailbox);
  const env = serverEnv();

  if (mailbox.provider === "gmail" && !env.GMAIL_PUBSUB_TOPIC) {
    // Push is optional: without a topic the mailbox still sorts, just on the
    // delta sweep's cadence rather than instantly.
    console.warn("[subscriptions] GMAIL_PUBSUB_TOPIC unset; relying on polling");
    return null;
  }

  const { data: existing } = await db
    .from("provider_subscriptions")
    .select("*")
    .eq("mailbox_id", mailbox.id)
    .maybeSingle<ProviderSubscription>();

  const clientState = existing?.client_state ?? randomToken(24);

  const params = {
    notificationUrl: webhookUrl(mailbox.provider === "gmail" ? "gmail" : "outlook"),
    clientState,
    topicName: env.GMAIL_PUBSUB_TOPIC,
  };

  const info: SubscriptionInfo = existing?.subscription_id
    ? await adapter.renewSubscription(toInfo(existing), params)
    : await adapter.subscribe(params);

  return persist(mailbox, info, existing);
}

export async function persist(
  mailbox: Mailbox,
  info: SubscriptionInfo,
  existing?: ProviderSubscription | null,
): Promise<ProviderSubscription> {
  const db = createAdminSupabase();

  // A fresh subscription carries a starting cursor; a renewal must not stomp
  // the cursor we have been advancing.
  const cursor =
    existing?.delta_state && Object.keys(existing.delta_state).length > 0
      ? (existing.delta_state as unknown as DeltaCursor)
      : info.cursor;

  const { data, error } = await db
    .from("provider_subscriptions")
    .upsert(
      {
        org_id: mailbox.org_id,
        mailbox_id: mailbox.id,
        provider: mailbox.provider,
        subscription_id: info.subscriptionId,
        resource: info.resource,
        client_state: info.clientState,
        history_id:
          info.cursor.kind === "gmail" ? info.cursor.historyId : null,
        delta_state: cursor as unknown as Json,
        expires_at: info.expiresAt?.toISOString() ?? null,
        status: "active",
        renew_failure_count: 0,
        last_renewed_at: new Date().toISOString(),
      },
      { onConflict: "mailbox_id,provider" },
    )
    .select("*")
    .single<ProviderSubscription>();

  if (error || !data) {
    throw new Error(`Could not save subscription: ${error?.message}`);
  }
  return data;
}

export function toInfo(row: ProviderSubscription): SubscriptionInfo {
  return {
    subscriptionId: row.subscription_id,
    resource: row.resource,
    clientState: row.client_state,
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    cursor: cursorFor(row),
  };
}

export function cursorFor(row: ProviderSubscription): DeltaCursor {
  const state = row.delta_state as unknown as DeltaCursor | undefined;
  if (state && typeof state === "object" && "kind" in state) return state;
  if (row.provider === "gmail") {
    return { kind: "gmail", historyId: row.history_id };
  }
  return { kind: "outlook", links: {} };
}

export async function saveCursor(
  mailboxId: string,
  cursor: DeltaCursor,
): Promise<void> {
  const db = createAdminSupabase();
  await db
    .from("provider_subscriptions")
    .update({
      delta_state: cursor as unknown as Json,
      history_id: cursor.kind === "gmail" ? cursor.historyId : null,
      last_delta_at: new Date().toISOString(),
    })
    .eq("mailbox_id", mailboxId);
}

export async function recordRenewFailure(
  mailboxId: string,
  error: unknown,
): Promise<void> {
  const db = createAdminSupabase();
  const { data } = await db
    .from("provider_subscriptions")
    .select("renew_failure_count")
    .eq("mailbox_id", mailboxId)
    .maybeSingle<{ renew_failure_count: number }>();

  const count = (data?.renew_failure_count ?? 0) + 1;
  await db
    .from("provider_subscriptions")
    .update({
      renew_failure_count: count,
      // Three misses is well past the point where push is still working.
      status: count >= 3 ? "failed" : "expiring",
    })
    .eq("mailbox_id", mailboxId);

  if (error instanceof ProviderError && error.needsReauth) {
    const { data: was } = await db
      .from("mailboxes")
      .select("status")
      .eq("id", mailboxId)
      .maybeSingle<{ status: string }>();

    await db
      .from("mailboxes")
      .update({ status: "needs_reauth", sort_enabled: false })
      .eq("id", mailboxId);

    if (was?.status !== "needs_reauth") {
      await notifyNeedsReauth(mailboxId).catch((e) =>
        console.error("[reauth notice]", e),
      );
    }
  }
}
