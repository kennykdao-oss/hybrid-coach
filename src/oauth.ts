// OAuth 2.1 authorization server for the HYBRID Claude connector (single owner).
// - Dynamic client registration, limited to Claude's redirect hosts (D-033).
// - Authorization code + PKCE S256 only. Consent requires a fresh passkey assertion: no cookie, no password.
// - Access tokens 1 h; refresh tokens 30 d, rotated on every use; reuse of a rotated refresh token revokes the whole family.
// - Tokens are accepted only by /mcp. They never satisfy /api/* (see principalFrom) and can't approve anything.
import { Hono } from "hono";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { z } from "zod";
import { assertionOptions, verifyAssertion, type AuthEnv } from "./auth";
import { nowIso, sha256, timingSafeEqual, ulid } from "./util";

export type OAuthEnv = AuthEnv;
export const SCOPE = "hybrid:read hybrid:propose";
const ACCESS_S = 3600, REFRESH_D = 30, CODE_MIN = 5, MAX_CLIENTS = 50;
const REDIRECT_HOSTS = ["claude.ai", "claude.com"];

const plus = (ms: number) => new Date(Date.now() + ms).toISOString();
const rand = (bytes = 32) => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(bytes)));
const origin = (env: OAuthEnv) => { if (!env.ORIGIN) throw new Error("ORIGIN not configured"); return env.ORIGIN; };
export const resourceUrl = (env: OAuthEnv) => origin(env) + "/mcp";

export function redirectAllowed(env: OAuthEnv, uri: string) {
  let u: URL; try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:" && REDIRECT_HOSTS.includes(u.hostname)) return true;
  // Local development only: loopback redirects when HYBRID itself runs on localhost.
  return origin(env).startsWith("http://localhost") && u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname);
}

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version" };
export const oauth = new Hono<{ Bindings: OAuthEnv }>();
oauth.options("/oauth/*", c => new Response(null, { status: 204, headers: cors }));
oauth.options("/.well-known/*", c => new Response(null, { status: 204, headers: cors }));

// ---------- discovery ----------
const asMeta = (env: OAuthEnv) => ({
  issuer: origin(env), authorization_endpoint: origin(env) + "/oauth/authorize", token_endpoint: origin(env) + "/oauth/token",
  registration_endpoint: origin(env) + "/oauth/register", revocation_endpoint: origin(env) + "/oauth/revoke",
  response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"], scopes_supported: SCOPE.split(" "),
});
const prMeta = (env: OAuthEnv) => ({ resource: resourceUrl(env), authorization_servers: [origin(env)], scopes_supported: SCOPE.split(" "), bearer_methods_supported: ["header"], resource_name: "HYBRID" });
oauth.get("/.well-known/oauth-authorization-server", c => c.json(asMeta(c.env), 200, cors));
oauth.get("/.well-known/oauth-authorization-server/*", c => c.json(asMeta(c.env), 200, cors));
oauth.get("/.well-known/openid-configuration", c => c.json(asMeta(c.env), 200, cors));
oauth.get("/.well-known/oauth-protected-resource", c => c.json(prMeta(c.env), 200, cors));
oauth.get("/.well-known/oauth-protected-resource/*", c => c.json(prMeta(c.env), 200, cors));

// ---------- dynamic client registration (RFC 7591) ----------
oauth.post("/oauth/register", async c => {
  const b = z.object({ redirect_uris: z.array(z.string().max(500)).min(1).max(5), client_name: z.string().max(100).optional(),
    token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional() }).passthrough().safeParse(await c.req.json().catch(() => null));
  const err = (d: string, e = "invalid_client_metadata") => c.json({ error: e, error_description: d }, 400, cors);
  if (!b.success) return err("redirect_uris is required.");
  const bad = b.data.redirect_uris.find(u => !redirectAllowed(c.env, u));
  if (bad) return err("Only Claude (claude.ai / claude.com) redirect URIs are accepted by this server.", "invalid_redirect_uri");
  // Registration is open by design (Claude registers itself). Unused registrations expire after an hour so nobody can fill the slots.
  await c.env.DB.prepare(`DELETE FROM oauth_client WHERE created_at < ? AND id NOT IN (SELECT client_id FROM oauth_token) AND id NOT IN (SELECT client_id FROM oauth_code)`).bind(plus(-3600_000)).run();
  const n = await c.env.DB.prepare("SELECT COUNT(*) n FROM oauth_client WHERE revoked_at IS NULL").first<number>("n");
  if ((n ?? 0) >= MAX_CLIENTS) return err("Too many registered clients.");
  const id = "hyc_" + rand(16), method = b.data.token_endpoint_auth_method ?? "none";
  const secret = method === "none" ? null : "hys_" + rand(32);
  await c.env.DB.prepare("INSERT INTO oauth_client (id, name, redirect_uris, secret_hash, auth_method, created_at) VALUES (?,?,?,?,?,?)")
    .bind(id, (b.data.client_name ?? "Claude").slice(0, 100), JSON.stringify(b.data.redirect_uris), secret ? await sha256(secret) : null, method, nowIso()).run();
  return c.json({ client_id: id, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: b.data.redirect_uris, client_name: b.data.client_name ?? "Claude", token_endpoint_auth_method: method,
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201, cors);
});

// ---------- authorization ----------
const AuthQ = z.object({ response_type: z.literal("code"), client_id: z.string().max(100), redirect_uri: z.string().max(500), code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal("S256"), state: z.string().max(500).optional(), scope: z.string().max(200).optional(), resource: z.string().max(500).optional() });
type AuthQT = z.infer<typeof AuthQ>;
async function checkAuthRequest(env: OAuthEnv, q: Record<string, unknown>): Promise<{ q: AuthQT; client: any } | { error: string }> {
  const client = typeof q.client_id === "string" ? await env.DB.prepare("SELECT * FROM oauth_client WHERE id = ? AND revoked_at IS NULL").bind(q.client_id).first<any>() : null;
  if (!client) return { error: "Unknown application. Remove the connector in Claude and add it again." };
  if (typeof q.redirect_uri !== "string" || !(JSON.parse(client.redirect_uris) as string[]).includes(q.redirect_uri)) return { error: "This return address isn't registered for the application." };
  const p = AuthQ.safeParse(q);
  if (!p.success) return { error: "The sign-in request is incomplete (HYBRID requires PKCE with S256)." };
  if (p.data.resource && p.data.resource.replace(/\/$/, "") !== resourceUrl(env)) return { error: "The request is for a different server." };
  return { q: p.data, client };
}
const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
function page(body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>HYBRID · Connect Claude</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@300..600&display=swap"><script src="/theme.js"></script><link rel="stylesheet" href="/app.css"></head><body><div class="gate"><div class="box"><div class="wm">HYBRID</div>${body}</div></div>
<script type="module" src="/oauth.js"></script></body></html>`;
}
oauth.get("/oauth/authorize", async c => {
  const r = await checkAuthRequest(c.env, c.req.query());
  c.header("Cache-Control", "no-store");
  if ("error" in r) return c.html(page(`<h1>Can't connect</h1><p class="err">${esc(r.error)}</p>`), 400);
  const host = new URL(r.q.redirect_uri).hostname;
  return c.html(page(`<h1>Connect ${esc(r.client.name)}</h1>
  <p class="small">${esc(r.client.name)} (returns to <b>${esc(host)}</b>) is asking to:</p>
  <ul class="small" style="text-align:left;margin:0 0 14px;padding-left:20px;display:grid;gap:6px">
    <li><b>Read</b> your HYBRID data: daily nutrition totals, weight, recovery and sleep, targets, goal and coaching history.</li>
    <li><b>Propose</b> target changes and save coaching notes, action items and check-ins.</li></ul>
  <p class="small muted">It can't approve anything, change your targets or settings, or delete data. Proposals wait for you in HYBRID, where approving needs Face ID.</p>
  <p class="small" style="border:1px solid var(--warn);border-radius:10px;padding:8px 10px;text-align:left"><b>Only allow this if you just tapped Connect in your own Claude account.</b> If someone sent you this link, cancel: allowing would give their Claude your data.</p>
  <div class="row" style="justify-content:center"><button class="btn ghost" id="deny">Cancel</button><button class="btn primary" id="allow">Allow with Face ID</button></div>
  <p class="err small" id="msg" role="alert"></p>
  <script type="application/json" id="req">${JSON.stringify(r.q).replace(/</g, "\\u003c")}</script>`));
});
oauth.post("/oauth/authorize/options", async c => c.json(await assertionOptions(c.env, "oauth"), 200, { "Cache-Control": "no-store" }));
oauth.post("/oauth/authorize/decision", async c => {
  const b = z.object({ request: z.record(z.unknown()), approve: z.boolean(), challenge_id: z.string().max(40).optional(), response: z.any().optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Malformed request." }, 400);
  const r = await checkAuthRequest(c.env, b.data.request);
  if ("error" in r) return c.json({ error: r.error }, 400);
  const back = new URL(r.q.redirect_uri);
  if (r.q.state) back.searchParams.set("state", r.q.state);
  back.searchParams.set("iss", origin(c.env));
  if (!b.data.approve) { back.searchParams.set("error", "access_denied"); return c.json({ redirect: back.toString() }); }
  if (!b.data.challenge_id || !b.data.response) return c.json({ error: "Face ID is required." }, 400);
  const v = await verifyAssertion(c.env, b.data.challenge_id, "oauth", b.data.response);
  if ("error" in v) return c.json({ error: v.error }, v.status as 400);
  const code = "hyo_" + rand(32);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO oauth_code (code_hash, client_id, redirect_uri, code_challenge, resource, scope, expires_at) VALUES (?,?,?,?,?,?,?)")
      .bind(await sha256(code), r.client.id, r.q.redirect_uri, r.q.code_challenge, resourceUrl(c.env), SCOPE, plus(CODE_MIN * 60_000)),
    c.env.DB.prepare("INSERT INTO auth_event (id, kind, detail, created_at) VALUES (?,?,?,?)").bind(ulid(), "oauth_grant", r.client.name, nowIso()),
  ]);
  back.searchParams.set("code", code);
  return c.json({ redirect: back.toString() });
});

// ---------- token ----------
async function clientAuth(c: any, form: Record<string, string>) {
  let id = form.client_id, secret = form.client_secret;
  const basic = /^Basic (.+)$/.exec(c.req.header("Authorization") ?? "");
  if (basic) { try { const [u, p] = atob(basic[1]!).split(":"); id = decodeURIComponent(u ?? ""); secret = decodeURIComponent(p ?? ""); } catch { return null; } }
  if (!id) return null;
  const cl = await (c.env.DB as D1Database).prepare("SELECT * FROM oauth_client WHERE id = ? AND revoked_at IS NULL").bind(id).first<any>();
  if (!cl) return null;
  if (cl.auth_method !== "none" && !(secret && timingSafeEqual(await sha256(secret), cl.secret_hash))) return null;
  return cl;
}
async function issue(db: D1Database, clientId: string, family: string, scope: string) {
  const access = "hya_" + rand(32), refresh = "hyr_" + rand(32), now = nowIso();
  await db.batch([
    db.prepare("INSERT INTO oauth_token (token_hash, kind, client_id, family, scope, created_at, expires_at) VALUES (?,?,?,?,?,?,?)").bind(await sha256(access), "access", clientId, family, scope, now, plus(ACCESS_S * 1000)),
    db.prepare("INSERT INTO oauth_token (token_hash, kind, client_id, family, scope, created_at, expires_at) VALUES (?,?,?,?,?,?,?)").bind(await sha256(refresh), "refresh", clientId, family, scope, now, plus(REFRESH_D * 86400_000)),
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_S, refresh_token: refresh, scope };
}
oauth.post("/oauth/token", async c => {
  const form = Object.fromEntries(Object.entries(await c.req.parseBody().catch(() => ({}))).map(([k, v]) => [k, String(v)])) as Record<string, string>;
  const h = { ...cors, "Cache-Control": "no-store", Pragma: "no-cache" };
  const err = (e: string, d: string, s = 400) => c.json({ error: e, error_description: d }, s as 400, h);
  const cl = await clientAuth(c, form);
  if (!cl) return err("invalid_client", "Unknown client or bad credentials.", 401);
  const db = c.env.DB;
  if (form.grant_type === "authorization_code") {
    const hash = await sha256(form.code ?? "");
    const code = await db.prepare("SELECT * FROM oauth_code WHERE code_hash = ?").bind(hash).first<any>();
    if (!code || code.client_id !== cl.id) return err("invalid_grant", "Unknown code.");
    if (code.used_at) {   // replayed code: revoke anything it produced
      await db.prepare("UPDATE oauth_token SET revoked_at = ? WHERE family = ? AND revoked_at IS NULL").bind(nowIso(), "f_" + hash.slice(0, 32)).run();
      return err("invalid_grant", "Code already used.");
    }
    await db.prepare("UPDATE oauth_code SET used_at = ? WHERE code_hash = ?").bind(nowIso(), hash).run();
    if (code.expires_at < nowIso()) return err("invalid_grant", "Code expired.");
    if (form.redirect_uri && form.redirect_uri !== code.redirect_uri) return err("invalid_grant", "redirect_uri mismatch.");
    if (form.resource && form.resource.replace(/\/$/, "") !== code.resource) return err("invalid_target", "Wrong resource.");
    const verifier = form.code_verifier ?? "";
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return err("invalid_grant", "code_verifier required.");
    const digest = isoBase64URL.fromBuffer(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    if (!timingSafeEqual(digest, code.code_challenge)) return err("invalid_grant", "PKCE verification failed.");
    return c.json(await issue(db, cl.id, "f_" + hash.slice(0, 32), code.scope), 200, h);
  }
  if (form.grant_type === "refresh_token") {
    const hash = await sha256(form.refresh_token ?? "");
    const t = await db.prepare("SELECT * FROM oauth_token WHERE token_hash = ? AND kind = 'refresh'").bind(hash).first<any>();
    if (!t || t.client_id !== cl.id) return err("invalid_grant", "Unknown refresh token.");
    if (t.revoked_at) {   // reuse of a rotated token = likely theft: revoke the family
      await db.prepare("UPDATE oauth_token SET revoked_at = ? WHERE family = ? AND revoked_at IS NULL").bind(nowIso(), t.family).run();
      return err("invalid_grant", "Refresh token was already used.");
    }
    if (t.expires_at < nowIso()) return err("invalid_grant", "Refresh token expired.");
    await db.prepare("UPDATE oauth_token SET revoked_at = ? WHERE token_hash = ?").bind(nowIso(), hash).run();
    return c.json(await issue(db, cl.id, t.family, t.scope), 200, h);
  }
  return err("unsupported_grant_type", "Use authorization_code or refresh_token.");
});
oauth.post("/oauth/revoke", async c => {
  const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
  const cl = await clientAuth(c, Object.fromEntries(Object.entries(form).map(([k, v]) => [k, String(v)])));
  if (cl) {
    const t = await c.env.DB.prepare("SELECT family FROM oauth_token WHERE token_hash = ? AND client_id = ?").bind(await sha256(String(form.token ?? "")), cl.id).first<any>();
    if (t) await c.env.DB.prepare("UPDATE oauth_token SET revoked_at = ? WHERE family = ? AND revoked_at IS NULL").bind(nowIso(), t.family).run();
  }
  return c.body(null, 200, cors);
});

/** Bearer check for /mcp. Returns the client or null. */
export async function mcpPrincipal(c: any): Promise<{ clientId: string; clientName: string } | null> {
  const tok = (c.req.header("Authorization") ?? "").replace(/^Bearer /, "").trim();
  if (!tok.startsWith("hya_")) return null;
  const db = c.env.DB as D1Database;
  const t = await db.prepare(`SELECT t.client_id, t.expires_at, t.last_used_at, k.name FROM oauth_token t JOIN oauth_client k ON k.id = t.client_id
    WHERE t.token_hash = ? AND t.kind = 'access' AND t.revoked_at IS NULL AND k.revoked_at IS NULL`).bind(await sha256(tok)).first<any>();
  if (!t || t.expires_at < nowIso()) return null;
  if (!t.last_used_at || Date.now() - Date.parse(t.last_used_at) > 300_000)
    await db.prepare("UPDATE oauth_token SET last_used_at = ? WHERE token_hash = ?").bind(nowIso(), await sha256(tok)).run();
  return { clientId: t.client_id, clientName: t.name };
}

// ---------- owner management (mounted at /api/connector) ----------
export const connectorApi = new Hono<{ Bindings: OAuthEnv }>();
connectorApi.get("/", async c => {
  const rows = (await c.env.DB.prepare(`SELECT k.id, k.name, k.created_at, MAX(t.last_used_at) last_used_at,
      SUM(CASE WHEN t.kind='refresh' AND t.revoked_at IS NULL AND t.expires_at > ? THEN 1 ELSE 0 END) active
    FROM oauth_client k LEFT JOIN oauth_token t ON t.client_id = k.id WHERE k.revoked_at IS NULL GROUP BY k.id ORDER BY k.created_at DESC`).bind(nowIso()).all<any>()).results;
  return c.json({ url: resourceUrl(c.env), clients: rows.filter(r => r.active > 0) });
});
connectorApi.delete("/:id", async c => {
  const id = c.req.param("id"), now = nowIso();
  await c.env.DB.batch([c.env.DB.prepare("UPDATE oauth_client SET revoked_at = ? WHERE id = ?").bind(now, id),
    c.env.DB.prepare("UPDATE oauth_token SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL").bind(now, id)]);
  return c.json({ ok: true });
});
