import pg from "pg";
import { loadConfig } from "./config";
import { createImapFlowConnection } from "./connection";
import { KeyRing } from "./crypto";
import { HttpMainApp } from "./main-app";
import { Mailboxes } from "./mailboxes";
import { Poller } from "./poller";
import { createServer } from "./server";
import { ImapStore } from "./store";

/**
 * services/imap-poller: holds IMAP connections the Worker cannot, polls
 * inboxes in place of webhooks, and runs MailAdapter calls for the Worker.
 * Classification never happens here — changes go back to the Worker, which
 * sorts them through the same pipeline as Gmail and Outlook.
 */

/** Structured, one line per event. Mailbox ids and error codes only. */
function log(message: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), message, ...fields }));
}

async function main() {
  const config = loadConfig();

  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: 5,
    ssl: config.DATABASE_CA_CERT ? { ca: config.DATABASE_CA_CERT } : undefined,
  });
  pool.on("error", (error) => log("database pool error", { error: error.message }));

  const store = new ImapStore(pool, new KeyRing(config.IMAP_CREDENTIAL_KEYS));
  const mainApp = new HttpMainApp(config.MAIN_APP_URL, config.IMAP_SERVICE_SECRET);
  const mailboxes = new Mailboxes({ store, mainApp, connect: createImapFlowConnection, log });

  const poller = new Poller({
    store,
    adapterFor: (id) => mailboxes.adapter(id),
    mainApp,
    instanceId: config.instanceId,
    intervalMs: config.POLL_INTERVAL_MS,
    concurrency: config.POLL_CONCURRENCY,
    log,
  });

  // The backstop for a needs_reauth report that did not get through.
  const reauthSweep = setInterval(async () => {
    try {
      for (const id of await store.unreportedReauth()) {
        await mainApp.reportNeedsReauth(id, "repeated_login_failures");
      }
    } catch (error) {
      log("reauth sweep failed", { error: String(error) });
    }
  }, config.POLL_INTERVAL_MS);

  const server = createServer({
    secret: config.IMAP_SERVICE_SECRET,
    adapterFor: (id) => mailboxes.adapter(id),
    connect: (params) => mailboxes.connect(params),
    forget: (id) => mailboxes.forget(id),
    health: () => ({ polling: poller.inFlight, instance: config.instanceId }),
    log,
  });

  server.listen(config.PORT, "0.0.0.0", () => log("listening", { port: config.PORT }));
  poller.start();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log("shutting down", { signal });
    clearInterval(reauthSweep);
    server.close();
    await poller.stop();
    await mailboxes.sessions.closeAll();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error) => {
  // Config errors name the variable, never its value.
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
