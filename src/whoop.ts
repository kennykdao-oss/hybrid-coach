// WHOOP API v2 integration: OAuth (authorization code + offline refresh), encrypted token storage,
// rotation-safe refresh, and budgeted, resumable sync of cycles, recoveries, sleeps and workouts.
// Endpoints and field names verified against developer.whoop.com (2026-11-30).
import { Hono } from "hono";
import { z } from "zod";
import { decrypt, encrypt } from "./crypto";
import { nowIso, sha256, ulid } from "./util";

export type WhoopEnv = { DB: D1Database; TOKEN_ENCRYPTION_KEY?: string; ORIGIN?: string };
export const WHOOP = {
  authUrl: "https://api.prod.whoop.com/oauth/oauth2/auth",
  tokenUrl: "https://api.prod.whoop.com/oauth/oauth2/token",
  api: "https://api.prod.whoop.com/developer/v2",
  scopes: "offline read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement",
};
const RESOURCES = [
  { key: "cycle", path: "/cycle" }, { key: "recovery", path: "/recovery" },
  { key: "sleep", path: "/activity/sleep" }, { key: "workout", path: "/activity/workout" },
] as const;
const DEFAULT_BACKFILL_FROM = "2025-01-01T00:00:00.000Z";
const redirectUri = (env: WhoopEnv) => `${env.ORIGIN}/oauth/whoop/callback`;
const plus = (ms: number) => new Date(Date.now() + ms).toISOString();

export class WhoopError extends Error { constructor(public kind: "rate_limited" | "auth" | "http" | "config", msg: string) { super(msg); } }

// ---------- storage helpers ----------
type Row = Record<string, any>;
async function getRow(db: D1Database): Promise<Row | null> { return db.prepare("SELECT * FROM integration WHERE provider='whoop'").first<Row>(); }
async function setFields(db: D1Database, f: Record<string, unknown>) {
  const keys = Object.keys(f);
  await db.prepare(`INSERT INTO integration (provider, ${keys.join(",")}, updated_at) VALUES ('whoop', ${keys.map(() => "?").join(",")}, ?)
    ON CONFLICT (provider) DO UPDATE SET ${keys.map(k => `${k}=excluded.${k}`).join(",")}, updated_at=excluded.updated_at`).bind(...Object.values(f), nowIso()).run();
}
const sec = (env: WhoopEnv, v: string, p: string) => encrypt(env.TOKEN_ENCRYPTION_KEY, v, `whoop:${p}`);
const unsec = (env: WhoopEnv, v: string, p: string) => decrypt(env.TOKEN_ENCRYPTION_KEY, v, `whoop:${p}`);

// ---------- OAuth ----------
async function tokenRequest(params: Record<string, string>) {
  const r = await fetch(WHOOP.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(params) });
  const j = await r.json().catch(() => ({})) as any;
  if (!r.ok || !j.access_token) throw new WhoopError(r.status === 429 ? "rate_limited" : r.status === 400 || r.status === 401 ? "auth" : "http", `WHOOP token request failed (${r.status})`);
  return j as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
}
async function saveTokens(env: WhoopEnv, t: { access_token: string; refresh_token?: string; expires_in?: number; scope?: string }, extra: Record<string, unknown> = {}) {
  await setFields(env.DB, { access_token_enc: await sec(env, t.access_token, "access"),
    ...(t.refresh_token ? { refresh_token_enc: await sec(env, t.refresh_token, "refresh") } : {}),
    expires_at: plus(((t.expires_in ?? 3600) - 60) * 1000), ...(t.scope ? { scopes: t.scope } : {}), refresh_lock_until: null, ...extra });
}
export async function startConnect(env: WhoopEnv) {
  const row = await getRow(env.DB);
  if (!row?.client_id || !row.client_secret_enc) throw new WhoopError("config", "Add your WHOOP app's Client ID and Client Secret first.");
  const state = ulid() + ulid();                    // 52 chars; WHOOP needs ≥ 8
  await env.DB.prepare("INSERT INTO oauth_state (state_hash, provider, expires_at) VALUES (?, 'whoop', ?)").bind(await sha256(state), plus(10 * 60_000)).run();
  const u = new URL(WHOOP.authUrl);
  for (const [k, v] of Object.entries({ client_id: row.client_id, redirect_uri: redirectUri(env), response_type: "code", scope: WHOOP.scopes, state })) u.searchParams.set(k, v);
  return u.toString();
}
export async function finishConnect(env: WhoopEnv, code: string, state: string) {
  const h = await sha256(state);
  const st = await env.DB.prepare("SELECT expires_at FROM oauth_state WHERE state_hash = ? AND provider='whoop'").bind(h).first<{ expires_at: string }>();
  await env.DB.prepare("DELETE FROM oauth_state WHERE state_hash = ? OR expires_at < ?").bind(h, nowIso()).run();
  if (!st || st.expires_at < nowIso()) throw new WhoopError("auth", "This WHOOP sign-in link expired or was already used. Try connecting again.");
  const row = await getRow(env.DB);
  if (!row?.client_id || !row.client_secret_enc) throw new WhoopError("config", "WHOOP app credentials are missing.");
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri(env), client_id: row.client_id, client_secret: await unsec(env, row.client_secret_enc, "client_secret") });
  if (!t.refresh_token) throw new WhoopError("auth", "WHOOP did not return a refresh token (the offline scope is required).");
  await saveTokens(env, t, { status: "connected", status_detail: null, connected_at: nowIso(), last_error: null,
    backfill_from: row.backfill_from ?? DEFAULT_BACKFILL_FROM, backfill_cursor: null, backfill_done: 0 });
  try { const p = await apiGet(env, "/user/profile/basic"); if (p?.user_id != null) await setFields(env.DB, { external_user_id: String(p.user_id) }); } catch { /* profile is optional */ }
}

/** Returns a valid access token, refreshing (with a DB lock, since refresh tokens rotate) when near expiry or when forced. */
async function accessToken(env: WhoopEnv, force = false): Promise<string> {
  let row = await getRow(env.DB);
  if (!row?.access_token_enc || row.status === "action_needed") throw new WhoopError("auth", "WHOOP isn't connected.");
  if (!force && row.expires_at > nowIso()) return unsec(env, row.access_token_enc, "access");
  const got = await env.DB.prepare("UPDATE integration SET refresh_lock_until = ? WHERE provider='whoop' AND (refresh_lock_until IS NULL OR refresh_lock_until < ?)")
    .bind(plus(30_000), nowIso()).run();
  if (!got.meta.changes) {                                    // someone else is refreshing: wait for their result
    await new Promise(r => setTimeout(r, 1500));
    row = await getRow(env.DB);
    if (row?.access_token_enc && row.expires_at > nowIso()) return unsec(env, row.access_token_enc, "access");
    throw new WhoopError("auth", "WHOOP token refresh is in progress; try again shortly.");
  }
  try {
    const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: await unsec(env, row.refresh_token_enc, "refresh"), client_id: row.client_id,
      client_secret: await unsec(env, row.client_secret_enc, "client_secret"), scope: "offline" });
    await saveTokens(env, t);
    return t.access_token;
  } catch (e) {
    if (e instanceof WhoopError && e.kind === "auth")
      await setFields(env.DB, { status: "action_needed", status_detail: "WHOOP access expired or was revoked. Reconnect WHOOP in Settings.", refresh_lock_until: null });
    else await setFields(env.DB, { refresh_lock_until: null });
    throw e;
  }
}

async function apiGet(env: WhoopEnv, path: string, params: Record<string, string | undefined> = {}): Promise<any> {
  const u = new URL(WHOOP.api + path);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(u, { headers: { Authorization: `Bearer ${await accessToken(env, attempt === 1)}`, Accept: "application/json" } });
    if (r.status === 401 && attempt === 0) continue;          // token may have been invalidated: refresh once
    if (r.status === 401) { await setFields(env.DB, { status: "action_needed", status_detail: "WHOOP rejected our access. Reconnect WHOOP in Settings." }); throw new WhoopError("auth", "WHOOP access was rejected."); }
    if (r.status === 429) throw new WhoopError("rate_limited", "WHOOP rate limit reached; will retry later.");
    if (!r.ok) throw new WhoopError("http", `WHOOP API error ${r.status} on ${path}`);
    return r.json();
  }
}

// ---------- mapping ----------
/** Local calendar date of a WHOOP timestamp using the record's own timezone offset ("-05:00"). */
export function localDateFromOffset(iso: string, offset?: string | null): string {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offset ?? "");
  const mins = m ? (m[1] === "-" ? -1 : 1) * (+m[2]! * 60 + +m[3]!) : 0;
  return new Date(Date.parse(iso) + mins * 60_000).toISOString().slice(0, 10);
}
/** A cycle begins at sleep onset; the day it belongs to is the day you were awake (local date of start + 12 h). */
export const cycleDay = (start: string, offset?: string | null) => localDateFromOffset(new Date(Date.parse(start) + 12 * 3600_000).toISOString(), offset);
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
function upserts(db: D1Database, kind: string, recs: any[]): D1PreparedStatement[] {
  const now = nowIso();
  return recs.map(r => {
    const s = r.score_state === "SCORED" ? r.score ?? {} : {};
    switch (kind) {
      case "cycle": return db.prepare(`INSERT INTO whoop_cycle (id, start_at, end_at, tz_offset, local_date, score_state, strain, kilojoule, avg_hr, max_hr, step_count, updated_at, synced_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET start_at=excluded.start_at, end_at=excluded.end_at, tz_offset=excluded.tz_offset, local_date=excluded.local_date,
        score_state=excluded.score_state, strain=excluded.strain, kilojoule=excluded.kilojoule, avg_hr=excluded.avg_hr, max_hr=excluded.max_hr, step_count=excluded.step_count, updated_at=excluded.updated_at, synced_at=excluded.synced_at`)
        .bind(r.id, r.start, r.end ?? null, r.timezone_offset ?? null, cycleDay(r.start, r.timezone_offset), r.score_state ?? null,
          n(s.strain), n(s.kilojoule), n(s.average_heart_rate), n(s.max_heart_rate), n(r.step_count), r.updated_at ?? null, now);
      case "recovery": return db.prepare(`INSERT INTO whoop_recovery (cycle_id, sleep_id, score_state, user_calibrating, recovery_score, rhr, hrv_ms, spo2, skin_temp_c, updated_at, synced_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (cycle_id) DO UPDATE SET sleep_id=excluded.sleep_id, score_state=excluded.score_state, user_calibrating=excluded.user_calibrating,
        recovery_score=excluded.recovery_score, rhr=excluded.rhr, hrv_ms=excluded.hrv_ms, spo2=excluded.spo2, skin_temp_c=excluded.skin_temp_c, updated_at=excluded.updated_at, synced_at=excluded.synced_at`)
        .bind(r.cycle_id, r.sleep_id ?? null, r.score_state ?? null, s.user_calibrating == null ? null : s.user_calibrating ? 1 : 0,
          n(s.recovery_score), n(s.resting_heart_rate), n(s.hrv_rmssd_milli), n(s.spo2_percentage), n(s.skin_temp_celsius), r.updated_at ?? null, now);
      case "sleep": {
        const st = s.stage_summary ?? {}, nd = s.sleep_needed ?? {};
        const asleep = [st.total_light_sleep_time_milli, st.total_slow_wave_sleep_time_milli, st.total_rem_sleep_time_milli].every(x => n(x) != null)
          ? st.total_light_sleep_time_milli + st.total_slow_wave_sleep_time_milli + st.total_rem_sleep_time_milli : null;
        const need = [nd.baseline_milli, nd.need_from_sleep_debt_milli, nd.need_from_recent_strain_milli, nd.need_from_recent_nap_milli].map(n);
        return db.prepare(`INSERT INTO whoop_sleep (id, cycle_id, start_at, end_at, tz_offset, local_date, nap, score_state, in_bed_ms, awake_ms, light_ms, sws_ms, rem_ms, asleep_ms,
          need_ms, debt_ms, respiratory_rate, performance_pct, consistency_pct, efficiency_pct, updated_at, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET cycle_id=excluded.cycle_id, start_at=excluded.start_at, end_at=excluded.end_at, tz_offset=excluded.tz_offset, local_date=excluded.local_date, nap=excluded.nap,
          score_state=excluded.score_state, in_bed_ms=excluded.in_bed_ms, awake_ms=excluded.awake_ms, light_ms=excluded.light_ms, sws_ms=excluded.sws_ms, rem_ms=excluded.rem_ms, asleep_ms=excluded.asleep_ms,
          need_ms=excluded.need_ms, debt_ms=excluded.debt_ms, respiratory_rate=excluded.respiratory_rate, performance_pct=excluded.performance_pct, consistency_pct=excluded.consistency_pct,
          efficiency_pct=excluded.efficiency_pct, updated_at=excluded.updated_at, synced_at=excluded.synced_at`)
          .bind(r.id, r.cycle_id ?? null, r.start, r.end ?? null, r.timezone_offset ?? null, localDateFromOffset(r.end ?? r.start, r.timezone_offset), r.nap ? 1 : 0, r.score_state ?? null,
            n(st.total_in_bed_time_milli), n(st.total_awake_time_milli), n(st.total_light_sleep_time_milli), n(st.total_slow_wave_sleep_time_milli), n(st.total_rem_sleep_time_milli), asleep,
            need.every(x => x != null) ? need.reduce((a, b) => a! + b!, 0) : null, need[1], n(s.respiratory_rate), n(s.sleep_performance_percentage),
            n(s.sleep_consistency_percentage), n(s.sleep_efficiency_percentage), r.updated_at ?? null, now);
      }
      default: return db.prepare(`INSERT INTO whoop_workout (id, start_at, end_at, tz_offset, local_date, sport_name, sport_id, score_state, strain, avg_hr, max_hr, kilojoule, percent_recorded,
          distance_m, altitude_gain_m, zones_json, updated_at, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET start_at=excluded.start_at, end_at=excluded.end_at, tz_offset=excluded.tz_offset, local_date=excluded.local_date, sport_name=excluded.sport_name,
          sport_id=excluded.sport_id, score_state=excluded.score_state, strain=excluded.strain, avg_hr=excluded.avg_hr, max_hr=excluded.max_hr, kilojoule=excluded.kilojoule,
          percent_recorded=excluded.percent_recorded, distance_m=excluded.distance_m, altitude_gain_m=excluded.altitude_gain_m, zones_json=excluded.zones_json, updated_at=excluded.updated_at, synced_at=excluded.synced_at`)
        .bind(r.id, r.start, r.end ?? null, r.timezone_offset ?? null, localDateFromOffset(r.start, r.timezone_offset), r.sport_name ?? null, n(r.sport_id), r.score_state ?? null,
          n(s.strain), n(s.average_heart_rate), n(s.max_heart_rate), n(s.kilojoule), n(s.percent_recorded), n(s.distance_meter), n(s.altitude_gain_meter),
          s.zone_durations ? JSON.stringify(s.zone_durations) : null, r.updated_at ?? null, now);
    }
  });
}

// ---------- sync ----------
type Cursor = { i: number; nextToken?: string; start: string; end?: string };
export type SyncResult = { mode: string; done: boolean; pages: number; records: number; error?: string };

/** Pages through the four collections within a time window, at most `maxPages` requests (Workers subrequest budget). Resumable via cursor. */
async function syncWindow(env: WhoopEnv, cur: Cursor, maxPages: number) {
  let pages = 0, records = 0;
  while (pages < maxPages && cur.i < RESOURCES.length) {
    const res = RESOURCES[cur.i]!;
    const data = await apiGet(env, res.path, { limit: "25", start: cur.start, end: cur.end, nextToken: cur.nextToken });
    const recs: any[] = Array.isArray(data?.records) ? data.records : [];
    if (recs.length) await env.DB.batch(upserts(env.DB, res.key, recs));
    pages++; records += recs.length;
    if (data?.next_token) cur.nextToken = data.next_token; else { cur.i++; cur.nextToken = undefined; }
  }
  return { cur, pages, records, done: cur.i >= RESOURCES.length };
}

export async function sync(env: WhoopEnv, mode: "recent" | "backfill", maxPages = 10): Promise<SyncResult> {
  const row = await getRow(env.DB);
  if (row?.status !== "connected") return { mode, done: true, pages: 0, records: 0, error: row?.status_detail ?? "WHOOP isn't connected." };
  const runId = ulid(), started = nowIso();
  try {
    let out;
    if (mode === "recent") {
      out = await syncWindow(env, { i: 0, start: plus(-3 * 86400_000) }, maxPages);
    } else {
      if (row.backfill_done) return { mode, done: true, pages: 0, records: 0 };
      const cur: Cursor = row.backfill_cursor ? JSON.parse(row.backfill_cursor) : { i: 0, start: row.backfill_from ?? DEFAULT_BACKFILL_FROM, end: row.connected_at ?? nowIso() };
      out = await syncWindow(env, cur, maxPages);
      await setFields(env.DB, { backfill_cursor: out.done ? null : JSON.stringify(out.cur), backfill_done: out.done ? 1 : 0 });
    }
    await setFields(env.DB, { last_sync_at: nowIso(), last_error: null });
    await env.DB.prepare("INSERT INTO sync_run (id, job, source_id, started_at, finished_at, status, n_upserted) VALUES (?,?,?,?,?,?,?)")
      .bind(runId, `whoop_${mode}`, "whoop", started, nowIso(), "ok", out.records).run();
    return { mode, done: out.done, pages: out.pages, records: out.records };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "WHOOP sync failed";
    await setFields(env.DB, { last_error: msg.slice(0, 200) });
    await env.DB.prepare("INSERT INTO sync_run (id, job, source_id, started_at, finished_at, status, error_redacted) VALUES (?,?,?,?,?,?,?)")
      .bind(runId, `whoop_${mode}`, "whoop", started, nowIso(), e instanceof WhoopError && e.kind === "rate_limited" ? "rate_limited" : "error", msg.slice(0, 200)).run();
    return { mode, done: false, pages: 0, records: 0, error: msg };
  }
}

// ---------- routes ----------
export const whoopApi = new Hono<{ Bindings: WhoopEnv }>();     // mounted at /api/whoop (authenticated)
whoopApi.get("/status", async c => {
  const r = await getRow(c.env.DB);
  const cnt = async (t: string) => (await c.env.DB.prepare(`SELECT COUNT(*) n FROM ${t}`).first<number>("n")) ?? 0;
  return c.json({ status: r?.status ?? "not_configured", detail: r?.status_detail ?? null, client_id: r?.client_id ?? null, has_secret: !!r?.client_secret_enc,
    connected_at: r?.connected_at ?? null, last_sync_at: r?.last_sync_at ?? null, last_error: r?.last_error ?? null, redirect_uri: redirectUri(c.env),
    backfill: { from: r?.backfill_from ?? DEFAULT_BACKFILL_FROM, done: !!r?.backfill_done, in_progress: !!r?.backfill_cursor },
    counts: { cycles: await cnt("whoop_cycle"), recoveries: await cnt("whoop_recovery"), sleeps: await cnt("whoop_sleep"), workouts: await cnt("whoop_workout") } });
});
whoopApi.put("/app", async c => {
  const p = z.object({ client_id: z.string().trim().min(8).max(200), client_secret: z.string().trim().min(8).max(500) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: "Paste both the Client ID and the Client Secret from your WHOOP app." }, 400);
  await setFields(c.env.DB, { client_id: p.data.client_id, client_secret_enc: await sec(c.env, p.data.client_secret, "client_secret"),
    access_token_enc: null, refresh_token_enc: null, expires_at: null, status: "configured", status_detail: null });
  return c.json({ ok: true });
});
whoopApi.post("/connect", async c => {
  try { return c.json({ url: await startConnect(c.env) }); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
whoopApi.post("/sync", async c => {
  const p = z.object({ mode: z.enum(["recent", "backfill"]).default("recent") }).safeParse(await c.req.json().catch(() => ({})));
  const r = await sync(c.env, p.success ? p.data.mode : "recent");
  return c.json(r, r.error && !r.done && r.pages === 0 ? 502 : 200);
});
whoopApi.post("/disconnect", async c => {
  try { await fetch(WHOOP.api + "/user/access", { method: "DELETE", headers: { Authorization: `Bearer ${await accessToken(c.env)}` } }); } catch { /* best effort */ }
  await setFields(c.env.DB, { access_token_enc: null, refresh_token_enc: null, expires_at: null, status: "configured", status_detail: "Disconnected. Your synced history is kept." });
  return c.json({ ok: true });
});

/** OAuth callback (public). Returns a tiny page that hops back to the app, so the SameSite=Strict session cookie is sent on the next load. */
export async function whoopCallback(c: any) {
  const url = new URL(c.req.url), code = url.searchParams.get("code"), state = url.searchParams.get("state"), err = url.searchParams.get("error");
  let target = "/#settings";
  if (err || !code || !state) target = "/#settings";
  else {
    try { await finishConnect(c.env, code, state); }
    catch (e) { await setFields(c.env.DB, { last_error: (e as Error).message.slice(0, 200) }); }
  }
  return c.html(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}"><title>HYBRID</title><p>Returning to HYBRID… <a href="${target}">Continue</a></p>`);
}
