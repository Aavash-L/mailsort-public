import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/providers/errors";
import type { DeltaCursor, DeltaResult } from "@/lib/providers/types";
import { Mailboxes } from "../src/mailboxes";
import { Poller } from "../src/poller";
import type { ImapStore } from "../src/store";
import { FakeImapServer } from "./fake-imap";
import { MemoryStore } from "./memory-store";

const INTERVAL = 120_000;

function recordingMainApp() {
  return {
    reported: [] as Array<{ mailboxId: string; messageIds: string[] }>,
    reauth: [] as string[],
    fail: false,
    async reportChanges(mailboxId: string, messageIds: string[]) {
      if (this.fail) throw new Error("Mailsort answered 503");
      this.reported.push({ mailboxId, messageIds });
    },
    async reportNeedsReauth(mailboxId: string) {
      this.reauth.push(mailboxId);
    },
  };
}

/** A real adapter over the fake server, wired exactly as index.ts wires it. */
function liveSetup() {
  const server = new FakeImapServer();
  const store = new MemoryStore();
  const mainApp = recordingMainApp();
  const mailboxes = new Mailboxes({
    store: store as unknown as ImapStore,
    mainApp,
    connect: (_server, login) => server.connect(login.user, login.pass),
    sessionOptions: { sleep: async () => {}, idleMs: 60_000 },
  });
  let clock = Date.now();
  const poller = new Poller({
    store,
    adapterFor: (id) => mailboxes.adapter(id),
    mainApp,
    instanceId: "test",
    intervalMs: INTERVAL,
    now: () => clock,
  });
  return {
    server,
    store,
    mainApp,
    mailboxes,
    poller,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("staggering", () => {
  it("spreads mailboxes across the interval instead of polling them all at once", async () => {
    const { store, poller, server } = liveSetup();
    for (let i = 0; i < 50; i++) store.addMailbox(`mbx-${i}`, { password: server.password });

    const offsets = [...store.mailboxes.keys()].map((id) => poller.offsetFor(id));
    expect(offsets.every((o) => o >= 0 && o < INTERVAL)).toBe(true);
    expect(new Set(offsets.map((o) => Math.floor(o / 10_000))).size).toBeGreaterThan(8);

    await poller.tick();
    // Only mailboxes whose offset is 0 would start now; practically none.
    expect(poller.inFlight).toBeLessThan(3);
  });

  it("gives each mailbox the same slot every time", () => {
    const { poller } = liveSetup();
    expect(poller.offsetFor("abc")).toBe(poller.offsetFor("abc"));
  });
});

describe("a poll", () => {
  it("reports new inbox mail to the Worker and advances the cursor", async () => {
    const { server, store, mainApp, poller } = liveSetup();
    store.addMailbox("m1", { password: server.password });
    // Relative to now: a fixed date ages out of the first poll's one-day
    // lookback and the test starts failing on a later day.
    server.deliver("INBOX", { from: "a@b.c", subject: "hi", internalDate: new Date(Date.now() - 3_600_000) });

    expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("polled");
    expect(mainApp.reported).toEqual([{ mailboxId: "m1", messageIds: [expect.stringMatching(/:1:INBOX$/)] }]);
    expect((await store.cursor("m1")).inbox?.lastUid).toBe(1);

    expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("polled");
    expect(mainApp.reported).toHaveLength(1);
  });

  it("does not move the cursor when the Worker could not take the changes", async () => {
    const { server, store, mainApp, poller } = liveSetup();
    store.addMailbox("m1", { password: server.password });
    await poller.startPoll({ id: "m1", orgId: "org" });
    server.deliver("INBOX", { from: "a@b.c", subject: "hi", internalDate: new Date() });

    mainApp.fail = true;
    expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("failed");
    mainApp.fail = false;
    expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("polled");
    expect(mainApp.reported.at(-1)?.messageIds).toEqual([expect.stringMatching(/:1:INBOX$/)]);
  });
});

describe("duplicate-poll prevention", () => {
  it("never runs two polls of one mailbox at once in the same process", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const deltaSync = vi.fn(async (cursor: DeltaCursor): Promise<DeltaResult> => {
      await gate;
      return { changes: [], cursor, expired: false };
    });
    const store = new MemoryStore();
    store.addMailbox("m1", { password: "x" });
    const poller = new Poller({
      store,
      adapterFor: async () => ({ deltaSync }),
      mainApp: recordingMainApp(),
      instanceId: "a",
    });

    const first = poller.startPoll({ id: "m1", orgId: "org" });
    expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("skipped");
    release();
    expect(await first).toBe("polled");
    expect(deltaSync).toHaveBeenCalledTimes(1);
  });

  it("never runs two polls of one mailbox at once across instances", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const deltaSync = vi.fn(async (cursor: DeltaCursor): Promise<DeltaResult> => {
      await gate;
      return { changes: [], cursor, expired: false };
    });
    const store = new MemoryStore();
    store.addMailbox("m1", { password: "x" });
    const make = (instanceId: string) =>
      new Poller({ store, adapterFor: async () => ({ deltaSync }), mainApp: recordingMainApp(), instanceId });

    const a = make("old-machine").startPoll({ id: "m1", orgId: "org" });
    await new Promise((r) => setTimeout(r, 0));
    expect(await make("new-machine").startPoll({ id: "m1", orgId: "org" })).toBe("skipped");
    release();
    expect(await a).toBe("polled");
    expect(deltaSync).toHaveBeenCalledTimes(1);
    // Released afterwards, so the next poll proceeds.
    expect(store.leases.size).toBe(0);
  });
});

describe("backoff", () => {
  it("doubles the wait after each failure, up to the cap, and resets on success", async () => {
    let fail = true;
    const store = new MemoryStore();
    store.addMailbox("m1", { password: "x" });
    const clock = 0;
    const poller = new Poller({
      store,
      adapterFor: async () => ({
        deltaSync: async (cursor) => {
          if (fail) throw new ProviderError("network", "down");
          return { changes: [], cursor, expired: false };
        },
      }),
      mainApp: recordingMainApp(),
      instanceId: "a",
      intervalMs: INTERVAL,
      maxBackoffMs: 8 * INTERVAL,
      now: () => clock,
    });

    const nextAfterPoll = async () => {
      await poller.startPoll({ id: "m1", orgId: "org" });
      return (poller as unknown as { schedule: Map<string, { nextAt: number }> }).schedule.get("m1")!.nextAt - clock;
    };

    expect(await nextAfterPoll()).toBe(2 * INTERVAL);
    expect(await nextAfterPoll()).toBe(4 * INTERVAL);
    expect(await nextAfterPoll()).toBe(8 * INTERVAL);
    expect(await nextAfterPoll()).toBe(8 * INTERVAL);
    expect(store.pollFailures.get("m1")).toBe(4);

    fail = false;
    expect(await nextAfterPoll()).toBe(INTERVAL);
    expect(store.pollFailures.get("m1")).toBe(0);
  });

  it("honours a server's own retry-after when it is longer", async () => {
    const store = new MemoryStore();
    store.addMailbox("m1", { password: "x" });
    const poller = new Poller({
      store,
      adapterFor: async () => ({
        deltaSync: async () => {
          throw new ProviderError("rate_limited", "slow down", { retryAfterMs: 3_600_000 });
        },
      }),
      mainApp: recordingMainApp(),
      instanceId: "a",
      now: () => 0,
    });
    await poller.startPoll({ id: "m1", orgId: "org" });
    expect((poller as unknown as { schedule: Map<string, { nextAt: number }> }).schedule.get("m1")!.nextAt).toBe(3_600_000);
  });
});

describe("a password that stops working", () => {
  it("marks the mailbox needs_reauth after five refused logins, once, and stops polling it", async () => {
    const { server, store, mainApp, poller } = liveSetup();
    store.addMailbox("m1", { password: "revoked-app-password" });

    for (let i = 0; i < 5; i++) {
      expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("failed");
    }
    expect(server.logins).toBe(5);
    expect(mainApp.reauth).toEqual(["m1"]);
    expect(await store.pollable()).toEqual([]);

    await poller.tick();
    expect(poller.inFlight).toBe(0);
    expect(server.logins).toBe(5);
  });

  it("does not count a server hiccup against the password", async () => {
    const { server, store, mainApp, poller } = liveSetup();
    store.addMailbox("m1", { password: server.password });
    server.loginResponse = { code: "UNAVAILABLE", text: "Service temporarily unavailable" };
    for (let i = 0; i < 6; i++) await poller.startPoll({ id: "m1", orgId: "org" });
    expect(mainApp.reauth).toEqual([]);
    expect(store.credentials.get("m1")!.failures).toBe(0);
  });

  it("starts over when a new app password is saved", async () => {
    const { server, store, mailboxes, poller } = liveSetup();
    store.addMailbox("m1", { password: "old" });
    for (let i = 0; i < 5; i++) await poller.startPoll({ id: "m1", orgId: "org" });
    expect(await store.pollable()).toEqual([]);

    const result = await mailboxes.connect({
      mailboxId: "m1",
      preset: "yahoo",
      email: "m1@yahoo.com",
      password: server.password,
    });
    expect(result).toEqual({ ok: true });
    expect((await store.pollable()).map((m) => m.id)).toEqual(["m1"]);
    expect(await poller.startPoll({ id: "m1", orgId: "org" })).toBe("polled");
  });
});

describe("connecting", () => {
  it("stores nothing when the password is wrong, and says why", async () => {
    const { store, mailboxes } = liveSetup();
    store.addMailbox("m1");
    const result = await mailboxes.connect({ mailboxId: "m1", preset: "yahoo", email: "m1@yahoo.com", password: "nope" });
    expect(result).toMatchObject({ ok: false, reason: "wrong_password" });
    expect((result as { message: string }).message).toContain("Yahoo");
    expect(store.credentials.has("m1")).toBe(false);
  });

  it("tells a locked account apart from a wrong password", async () => {
    const { server, store, mailboxes } = liveSetup();
    store.addMailbox("m1");
    server.loginResponse = { code: "AUTHENTICATIONFAILED", text: "Your account is locked. Please sign in via a web browser" };
    const result = await mailboxes.connect({ mailboxId: "m1", preset: "yahoo", email: "m1@yahoo.com", password: server.password });
    expect(result).toMatchObject({ ok: false, reason: "account_locked" });
  });

  it("refuses presets that are not switched on", async () => {
    const { store, mailboxes, server } = liveSetup();
    store.addMailbox("m1");
    const result = await mailboxes.connect({ mailboxId: "m1", preset: "aol", email: "m1@aol.com", password: server.password });
    expect(result).toMatchObject({ ok: false, reason: "unknown_preset" });
  });

  it("stores the password once it has proven itself, and leaves no connection open", async () => {
    const { server, store, mailboxes } = liveSetup();
    store.addMailbox("m1");
    const result = await mailboxes.connect({ mailboxId: "m1", preset: "yahoo", email: "m1@yahoo.com", password: server.password });
    expect(result).toEqual({ ok: true });
    expect(store.credentials.get("m1")?.server.host).toBe("imap.mail.yahoo.com");
    expect(server.openConnections).toBe(0);
  });
});
