import { Hono } from "hono";
import { api, type Env as ApiEnv } from "./api";
import { auth, authAdmin, principalFrom, type AuthEnv } from "./auth";
import { ingestBatch } from "./ingest";
import { Batch } from "./schema";
import { devicesApi, shortcutIngest } from "./shortcut";
import { mcp } from "./mcp";
import { connectorApi, oauth } from "./oauth";
import { coachApi, proposalsApi } from "./proposals";
import { photosApi } from "./photos";
import { training } from "./training";
import { notifyApi, runReminders, type NotifyEnv } from "./notify";
import { weekApi } from "./week";
import { sync as whoopSync, whoopApi, whoopCallback, type WhoopEnv } from "./whoop";

export type Env = ApiEnv & AuthEnv & WhoopEnv & NotifyEnv;

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)",
};

const app = new Hono<{ Bindings: Env }>();
app.use("*", async (c, next) => { await next(); for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(k, v); });
app.get("/health", c => c.json({ ok: true }));
app.route("/auth", auth);
app.get("/oauth/whoop/callback", whoopCallback);
// Claude connector: OAuth 2.1 (discovery, registration, passkey consent, tokens) and the MCP endpoint (its own bearer tokens).
app.route("/", oauth);
app.route("/mcp", mcp);

// Data routes: an owner session (passkey) or the owner token (local import CLI). Never anonymous.
app.use("/api/*", async (c, next) => {
  if (!c.env.RP_ID && !c.env.OWNER_TOKEN) return c.json({ error: "Server not configured." }, 503);
  const p = await principalFrom(c);
  if (!p) return c.json({ error: "Unauthorized" }, 401);
  // CSRF: cookie-authenticated writes must carry a custom header (cannot be sent cross-site without a CORS preflight).
  if (p.kind === "session" && c.req.method !== "GET" && c.req.header("X-Hybrid") !== "1") return c.json({ error: "Missing X-Hybrid header" }, 403);
  c.header("Cache-Control", "no-store");
  await next();
});
// iPhone Shortcut: write-only device token (or owner token); checked inside the route. Never reads data.
app.route("/ingest/shortcut", shortcutIngest);
// Bulk ingest: owner token only.
app.use("/ingest/*", async (c, next) => {
  if (new URL(c.req.url).pathname === "/ingest/shortcut") return next();
  if (!c.env.OWNER_TOKEN || c.env.OWNER_TOKEN.length < 32) return c.json({ error: "Server not configured: set OWNER_TOKEN (≥ 32 chars)." }, 503);
  const p = await principalFrom(c);
  if (p?.kind !== "owner_token") return c.json({ error: "Unauthorized" }, 401);
  await next();
});

app.post("/ingest/batch", async c => {
  const len = +(c.req.header("Content-Length") ?? 0);
  if (len > 512 * 1024) return c.json({ error: "Batch too large (max 512 KB)." }, 413);
  const p = Batch.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "Invalid batch", details: p.error.issues.slice(0, 10).map(i => ({ path: i.path.join("."), message: i.message })) }, 400);
  return c.json(await ingestBatch(c.env, p.data));
});

app.route("/api/auth", authAdmin);
app.route("/api/whoop", whoopApi);
app.route("/api/devices", devicesApi);
app.route("/api/proposals", proposalsApi);
app.route("/api/coach", coachApi);
app.route("/api/connector", connectorApi);
app.route("/api/training", training);
app.route("/api/notify", notifyApi);
app.route("/api/photos", photosApi);
app.route("/api/week", weekApi);
app.route("/api", api);

// Everything else: the dashboard's static files (they contain no personal data; all data comes from /api after login).
app.get("*", async c => (await import("./static")).serveStatic(new URL(c.req.url).pathname));

app.onError((err, c) => { console.error("unhandled", err.name, err.message.slice(0, 120)); return c.json({ error: "Internal error" }, 500); });

const HOURLY = "0 * * * *";
export default {
  fetch: app.fetch,
  // Hourly: phone reminders (each decides by local time). Nightly (04:00 UTC ≈ 23:00 ET) and morning (11:30 UTC ≈ 06:30 ET): WHOOP sync.
  async scheduled(e: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (e.cron === HOURLY) { ctx.waitUntil(runReminders(env).then(r => { if (r.length) console.log("reminders", JSON.stringify(r)); })); return; }
    ctx.waitUntil((async () => {
      const r = await whoopSync(env, "recent", 8);
      if (!r.error) await whoopSync(env, "backfill", 8);
    })());
  },
};
export { app };
