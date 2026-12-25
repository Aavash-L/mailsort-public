import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createImapFlowConnection } from "../src/connection";
import { classifyLoginFailure, toProviderError } from "../src/errors";
import { ImapAdapter } from "../src/adapter";
import { MailboxSession } from "../src/session";

/**
 * A scripted IMAP server on a real socket, so these tests exercise imapflow
 * itself: its LOGIN, its error objects, its reaction to a socket closing
 * mid-command. The in-memory fake cannot vouch for any of that.
 */

interface Script {
  login: string;
  /** Destroy the socket instead of answering this command. */
  dropOn?: string;
}

const servers: net.Server[] = [];

/** Sockets still open when a test ends: each one is a leaked connection. */
const openSockets = new Set<net.Socket>();

async function startServer(script: Script): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    openSockets.add(socket);
    socket.on("close", () => openSockets.delete(socket));
    socket.write("* OK [CAPABILITY IMAP4rev1 UIDPLUS MOVE] Fake Yahoo ready\r\n");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const [tag, rawCommand] = line.split(" ");
        const command = (rawCommand ?? "").toUpperCase();
        if (script.dropOn && command === script.dropOn) {
          socket.destroy();
          return;
        }
        switch (command) {
          case "CAPABILITY":
            socket.write("* CAPABILITY IMAP4rev1 UIDPLUS MOVE\r\n" + `${tag} OK done\r\n`);
            break;
          case "LOGIN":
            socket.write(`${tag} ${script.login}\r\n`);
            break;
          case "LIST":
            socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n' + `${tag} OK LIST done\r\n`);
            break;
          case "LOGOUT":
            socket.write("* BYE bye\r\n" + `${tag} OK\r\n`);
            socket.end();
            break;
          default:
            socket.write(`${tag} OK\r\n`);
        }
      }
    });
    socket.on("error", () => {});
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return { port, connections: () => connections };
}

afterEach(async () => {
  // Give a client that is closing a moment to finish, then insist it did.
  await new Promise((r) => setTimeout(r, 50));
  const leaked = openSockets.size;
  for (const socket of openSockets) socket.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  expect(leaked, "a connection was left open").toBe(0);
});

async function loginError(response: string): Promise<unknown> {
  const { port } = await startServer({ login: response });
  return createImapFlowConnection(
    { host: "127.0.0.1", port, secure: false },
    { user: "me@yahoo.com", pass: "nope" },
  ).then(
    () => null,
    (error) => error,
  );
}

describe("login failures, as imapflow reports them", () => {
  it("reads Yahoo's invalid-credentials answer as a wrong password", async () => {
    const error = await loginError("NO [AUTHENTICATIONFAILED] LOGIN Invalid credentials");
    expect(classifyLoginFailure(error)).toBe("wrong_password");
    expect(toProviderError(error, "signing in")).toMatchObject({ code: "auth_expired" });
  });

  it("reads a web-sign-in demand as a locked account", async () => {
    const error = await loginError(
      "NO [AUTHENTICATIONFAILED] Please verify your account by signing in via a web browser",
    );
    expect(classifyLoginFailure(error)).toBe("account_locked");
  });

  it("reads IMAP being switched off as such", async () => {
    const error = await loginError("NO [ALERT] IMAP access is disabled for this account");
    expect(classifyLoginFailure(error)).toBe("imap_disabled");
  });

  it("treats UNAVAILABLE as the server's problem, not the password's", async () => {
    const error = await loginError("NO [UNAVAILABLE] Service temporarily unavailable");
    expect(classifyLoginFailure(error)).toBe("server_error");
    expect(toProviderError(error, "signing in").code).toBe("server_error");
  });

  it("reports a refused connection as unreachable", async () => {
    const { port } = await startServer({ login: "OK" });
    await new Promise((r) => servers.pop()!.close(r));
    const error = await createImapFlowConnection(
      { host: "127.0.0.1", port, secure: false },
      { user: "a", pass: "b" },
    ).catch((e) => e);
    expect(classifyLoginFailure(error)).toBe("unreachable");
  });

  it("never puts the password in the error", async () => {
    const { port } = await startServer({ login: "NO [AUTHENTICATIONFAILED] Invalid credentials" });
    const error = await createImapFlowConnection(
      { host: "127.0.0.1", port, secure: false },
      { user: "me@yahoo.com", pass: "hunter2-secret-app-password" },
    ).catch((e) => e);
    const everything = JSON.stringify(error, Object.getOwnPropertyNames(error));
    expect(everything).not.toContain("hunter2-secret-app-password");
    expect(toProviderError(error, "signing in").message).not.toContain("hunter2");
  });
});

describe("a socket that dies mid-command", () => {
  it("surfaces as a retryable network error, after reconnect attempts", async () => {
    const { port, connections } = await startServer({ login: "OK LOGIN done", dropOn: "LIST" });
    const session = new MailboxSession({
      open: () =>
        createImapFlowConnection({ host: "127.0.0.1", port, secure: false }, { user: "a", pass: "b" }),
      sleep: async () => {},
      retries: 2,
    });
    const adapter = new ImapAdapter({ mailboxId: "m", email: "a", session });

    const error = await adapter.listFolders().catch((e) => e);
    expect(error).toMatchObject({ code: "network" });
    expect(connections()).toBe(3);
  });
});
