// Local stand-in for Supabase's API gateway: routes /auth/v1 and /rest/v1, and
// swaps the sb_… API keys for the signed roles those servers understand. It
// also answers as Resend, printing each email instead of sending it.
import { createHmac } from "node:crypto";
import http from "node:http";

const { JWT_SECRET, PUBLISHABLE_KEY, SECRET_KEY } = process.env;
const ROUTES = {
  "/auth/v1": { host: "auth", port: 9999 },
  "/rest/v1": { host: "rest", port: 3000 },
};

function roleToken(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role, iat: now, exp: now + 300 })}`;
  return `${body}.${createHmac("sha256", JWT_SECRET).update(body).digest("base64url")}`;
}

const ROLES = { [PUBLISHABLE_KEY]: "anon", [SECRET_KEY]: "service_role" };

async function printEmail(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { to, subject, text } = JSON.parse(body);
  console.log(`\n--- email to ${to} ---\n${subject}\n\n${text}\n---`);
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ id: "local" }));
}

http
  .createServer((req, res) => {
    const fail = (status, message) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ message }));
    };

    if (req.url === "/health") return res.end("ok");
    if (req.method === "POST" && req.url === "/emails") {
      return printEmail(req, res).catch(() => fail(400, "Bad request"));
    }

    const prefix = Object.keys(ROUTES).find((p) => req.url.startsWith(`${p}/`));
    if (!prefix) return fail(404, "Not found");
    const role = ROLES[req.headers.apikey];
    if (!role) return fail(401, "Invalid API key");

    // A signed-in user's own token passes through untouched.
    const headers = { ...req.headers };
    const bearer = headers.authorization?.replace(/^Bearer /i, "");
    if (!bearer || ROLES[bearer]) headers.authorization = `Bearer ${roleToken(role)}`;

    const upstream = http.request(
      { ...ROUTES[prefix], path: req.url.slice(prefix.length), method: req.method, headers },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("error", () => (res.headersSent ? res.destroy() : fail(502, "Not ready yet")));
    req.pipe(upstream);
  })
  .listen(8000, () => console.log("local Supabase gateway ready"));
