import { Hono } from "hono";
import { api, type Env as ApiEnv } from "./api";
import { ingestBatch } from "./ingest";
import { Batch } from "./schema";
import { timingSafeEqual } from "./util";

export type Env = ApiEnv & { OWNER_TOKEN?: string };

const app = new Hono<{ Bindings: Env }>();

app.get("/health", c => c.json({ ok: true }));

// Phase 2 auth: a single owner bearer token (wrangler secret). Passkey sessions replace this for the dashboard in Phase 3;
// the token remains for the local import CLI and iPhone Shortcut (to be split into per-device, write-only ingest tokens).
app.use("/api/*", auth);
app.use("/ingest/*", auth);
async function auth(c: any, next: () => Promise<void>) {
  const want = c.env.OWNER_TOKEN, got = (c.req.header("Authorization") ?? "").replace(/^Bearer /, "");
  if (!want || want.length < 32) return c.json({ error: "Server not configured: set OWNER_TOKEN (≥ 32 chars)." }, 503);
  if (!got || !timingSafeEqual(got, want)) return c.json({ error: "Unauthorized" }, 401);
  await next();
}

app.post("/ingest/batch", async c => {
  const len = +(c.req.header("Content-Length") ?? 0);
  if (len > 512 * 1024) return c.json({ error: "Batch too large (max 512 KB)." }, 413);
  const p = Batch.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "Invalid batch", details: p.error.issues.slice(0, 10).map(i => ({ path: i.path.join("."), message: i.message })) }, 400);
  return c.json(await ingestBatch(c.env, p.data));
});

app.route("/api", api);
app.onError((err, c) => { console.error("unhandled", err.name); return c.json({ error: "Internal error" }, 500); });

export default {
  fetch: app.fetch,
  // Scheduled jobs land in Phase 6; the handler exists so cron triggers in wrangler.toml are valid.
  async scheduled(_e: ScheduledController, _env: Env, _ctx: ExecutionContext) {},
};
export { app };
