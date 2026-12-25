import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Webhook endpoints must do two things and nothing else: prove the call is
 * genuine, and publish an event. Anything heavier and a provider's retry
 * policy turns one slow request into a storm.
 */

const sent: unknown[] = [];
const mailboxes = new Map<string, { id: string }>();
const subscriptions = new Map<
  string,
  { mailbox_id: string; client_state: string | null }
>();

vi.mock("@/inngest/client", async () => {
  const actual = await vi.importActual<typeof import("@/inngest/client")>(
    "@/inngest/client",
  );
  return {
    ...actual,
    inngest: {
      send: vi.fn(async (payload: unknown) => {
        sent.push(payload);
      }),
    },
  };
});

vi.mock("@/lib/sorting/delta", () => ({
  mailboxByAddress: vi.fn(async (email: string) => mailboxes.get(email) ?? null),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => ({
      select: () => ({
        eq: (_col: string, id: string) => ({
          maybeSingle: async () => ({ data: subscriptions.get(id) ?? null }),
        }),
      }),
    }),
  }),
}));

const { POST: googlePost } = await import("@/app/api/webhooks/google/route");
const { POST: microsoftPost, GET: microsoftGet } = await import(
  "@/app/api/webhooks/microsoft/route"
);

function pubsubRequest(payload: unknown, token?: string) {
  const url = new URL("https://app.test.local/api/webhooks/google");
  if (token) url.searchParams.set("token", token);
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        data: Buffer.from(JSON.stringify(payload)).toString("base64"),
        messageId: "pubsub-1",
      },
      subscription: "projects/p/subscriptions/s",
    }),
  }) as never;
}

beforeEach(() => {
  sent.length = 0;
  mailboxes.clear();
  subscriptions.clear();
  process.env.WEBHOOK_SECRET = "a-shared-secret-at-least-16";
});

describe("Gmail push endpoint", () => {
  it("rejects a call with no proof it came from Google", async () => {
    mailboxes.set("sam@example.com", { id: "11111111-1111-4111-8111-111111111111" });
    const response = await googlePost(pubsubRequest({ emailAddress: "sam@example.com" }));
    expect(response.status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("accepts the shared secret and publishes one event", async () => {
    mailboxes.set("sam@example.com", { id: "11111111-1111-4111-8111-111111111111" });
    const response = await googlePost(
      pubsubRequest(
        { emailAddress: "sam@example.com", historyId: "12345" },
        "a-shared-secret-at-least-16",
      ),
    );

    expect(response.status).toBe(204);
    expect(sent).toHaveLength(1);
  });

  it("does no provider work of its own", async () => {
    mailboxes.set("sam@example.com", { id: "11111111-1111-4111-8111-111111111111" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await googlePost(
      pubsubRequest({ emailAddress: "sam@example.com" }, "a-shared-secret-at-least-16"),
    );

    // Nothing may reach Gmail from inside a webhook handler.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  /** Pub/Sub redelivers anything it does not get a 2xx for, forever. */
  it("acknowledges a notification for a mailbox we no longer have", async () => {
    const response = await googlePost(
      pubsubRequest({ emailAddress: "gone@example.com" }, "a-shared-secret-at-least-16"),
    );
    expect(response.status).toBe(204);
    expect(sent).toHaveLength(0);
  });

  it("acknowledges an unparseable envelope rather than looping", async () => {
    const response = await googlePost(
      new Request(
        "https://app.test.local/api/webhooks/google?token=a-shared-secret-at-least-16",
        { method: "POST", body: "not json" },
      ) as never,
    );
    expect(response.status).toBe(204);
  });

  it("rejects a secret of the wrong length without leaking timing", async () => {
    const response = await googlePost(
      pubsubRequest({ emailAddress: "sam@example.com" }, "short"),
    );
    expect(response.status).toBe(401);
  });
});

describe("Microsoft Graph endpoint", () => {
  function notification(subscriptionId: string, clientState?: string) {
    return new Request("https://app.test.local/api/webhooks/microsoft", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        value: [{ subscriptionId, clientState, changeType: "created" }],
      }),
    }) as never;
  }

  /** Graph will not create a subscription unless this handshake works. */
  it("echoes the validation token as plain text", async () => {
    const request = new Request(
      "https://app.test.local/api/webhooks/microsoft?validationToken=abc123",
      { method: "POST" },
    ) as never;

    const response = await microsoftPost(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    await expect(response.text()).resolves.toBe("abc123");
  });

  it("answers the handshake on GET too", async () => {
    const response = await microsoftGet(
      new Request(
        "https://app.test.local/api/webhooks/microsoft?validationToken=xyz",
        { method: "GET" },
      ) as never,
    );
    await expect(response.text()).resolves.toBe("xyz");
  });

  it("publishes an event when the clientState matches", async () => {
    subscriptions.set("sub-1", {
      mailbox_id: "22222222-2222-4222-8222-222222222222",
      client_state: "secret-state",
    });

    const response = await microsoftPost(notification("sub-1", "secret-state"));
    expect(response.status).toBe(202);
    expect(sent).toHaveLength(1);
  });

  /** The URL is not a secret; clientState is what proves the caller. */
  it("ignores a notification whose clientState is wrong", async () => {
    subscriptions.set("sub-1", {
      mailbox_id: "22222222-2222-4222-8222-222222222222",
      client_state: "secret-state",
    });

    const response = await microsoftPost(notification("sub-1", "guessed"));
    expect(response.status).toBe(202);
    expect(sent).toHaveLength(0);
  });

  it("ignores a subscription we have never heard of", async () => {
    const response = await microsoftPost(notification("unknown-sub", "whatever"));
    expect(response.status).toBe(202);
    expect(sent).toHaveLength(0);
  });

  it("collapses several notifications for one mailbox into a single event", async () => {
    subscriptions.set("sub-1", {
      mailbox_id: "22222222-2222-4222-8222-222222222222",
      client_state: "s",
    });

    const request = new Request("https://app.test.local/api/webhooks/microsoft", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        value: [
          { subscriptionId: "sub-1", clientState: "s" },
          { subscriptionId: "sub-1", clientState: "s" },
          { subscriptionId: "sub-1", clientState: "s" },
        ],
      }),
    }) as never;

    await microsoftPost(request);
    expect(sent).toHaveLength(1);
    expect((sent[0] as unknown[]).length).toBe(1);
  });
});
