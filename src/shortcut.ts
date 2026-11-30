// iPhone Shortcut → HYBRID bridge for Apple Health nutrition (written there by Cronometer).
// The Shortcut sends one line per metric per day:  metric;date;value;unit
//   kcal;2026-11-30T00:00:00-05:00;2,450;kcal
// Sent with a write-only device token. Lines are parsed leniently; anything unreadable is reported back, never guessed.
import { Hono } from "hono";
import { z } from "zod";
import { addDays, isIsoDate, localDate } from "./analytics/dates";
import { ingestBatch } from "./ingest";
import { Batch } from "./schema";
import { nowIso, sha256, timingSafeEqual, ulid } from "./util";

type Env = { DB: D1Database; OWNER_TOKEN?: string; TZ_DEFAULT?: string };
const FIELD: Record<string, string> = {
  kcal: "kcal", energy: "kcal", calories: "kcal", "dietary energy": "kcal",
  protein: "protein_g", carbs: "carbs_g", carbohydrates: "carbs_g", fat: "fat_g", "total fat": "fat_g",
  fiber: "fiber_g", fibre: "fiber_g", water: "water_ml",
};
const MASS_TO_G: Record<string, number> = { g: 1, mg: 0.001, kg: 1000, oz: 28.349523125 };
const VOL_TO_ML: Record<string, number> = { ml: 1, l: 1000, "fl oz": 29.5735295625, floz: 29.5735295625, "fl_oz_us": 29.5735295625, cup: 236.5882365, cups: 236.5882365 };
const r1 = (x?: number) => x == null ? null : Math.round(x * 10) / 10;
const MAX_BODY = 32 * 1024, MAX_DAYS = 14;

function parseNumber(s: string): number | null {
  const t = s.trim().replace(/\s/g, "");
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return +t.replace(/,/g, "");   // 2,450.5
  if (/^-?\d+(\.\d+)?$/.test(t)) return +t;
  if (/^-?\d+,\d{1,2}$/.test(t)) return +t.replace(",", ".");                  // 64,3 (comma decimal)
  return null;
}
/** Calendar date the sample belongs to, in the phone's own local time. */
export function sampleDate(s: string, tz: string): string | null {
  const t = s.trim();
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(t);
  if (iso && isIsoDate(iso[1]!)) return iso[1]!;                                 // ISO 8601 carries the local date first
  const ms = Date.parse(t.replace(/\s+at\s+/i, " ").replace(/ /g, " "));     // "Nov 30, 2026 at 12:00 AM"
  if (!isNaN(ms)) { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  void tz; return null;
}
function toCanonical(field: string, v: number, unitRaw: string): number | null {
  const u = unitRaw.trim().toLowerCase().replace(/\.$/, "");
  if (field === "kcal") return !u || u === "kcal" || u === "cal" || u === "calories" ? v : u === "kj" ? v / 4.184 : null;
  if (field === "water_ml") return u ? (VOL_TO_ML[u] != null ? v * VOL_TO_ML[u]! : null) : v;
  return u ? (MASS_TO_G[u] != null ? v * MASS_TO_G[u]! : null) : v;
}

export function parseShortcutBody(body: string, tz: string) {
  const days = new Map<string, Record<string, number>>(), rejected: string[] = [], seen = new Set<string>();
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    if (seen.has(line)) continue;                                                // an identical line sent twice counts once
    seen.add(line);
    const parts = line.split(";");
    if (parts.length < 3) { rejected.push(line.slice(0, 80)); continue; }
    // The value may arrive as "2450" or, when the whole sample is inserted, as "2,450 kcal".
    const m = /^\s*(-?[\d.,\s]*\d)\s*([^\d\s].*)?$/.exec(parts[2]!.replace(/\u00a0|\u202f/g, " "));
    const field = FIELD[parts[0]!.trim().toLowerCase()], date = sampleDate(parts[1]!, tz), v = m ? parseNumber(m[1]!) : null;
    const val = field && v != null ? toCanonical(field, v, (parts[3] ?? "").trim() || (m?.[2] ?? "")) : null;
    if (!field || !date || val == null || val < 0 || val > 50000) { rejected.push(line.slice(0, 80)); continue; }
    const d = days.get(date) ?? {};
    d[field] = (d[field] ?? 0) + val;                                            // multiple samples for one day add up
    days.set(date, d);
  }
  // Implausible daily totals are refused rather than stored (usually a Shortcut wiring mistake).
  const MAX: Record<string, number> = { kcal: 10000, protein_g: 600, carbs_g: 1500, fat_g: 600, fiber_g: 200, water_ml: 15000 };
  for (const [date, d] of days) for (const k of Object.keys(d)) if (d[k]! > MAX[k]!) { rejected.push(`${k} ${date}: ${Math.round(d[k]!)} is not plausible`); delete d[k]; }
  for (const [date, d] of days) if (!Object.keys(d).length) days.delete(date);
  return { days, rejected };
}

// ---------- tokens ----------
export async function deviceFromRequest(c: any): Promise<{ id: string } | null> {
  const tok = (c.req.header("Authorization") ?? "").replace(/^Bearer /, "").trim();
  if (!tok || tok.length < 20 || tok.length > 200) return null;
  return c.env.DB.prepare("SELECT id FROM device_token WHERE token_hash = ? AND revoked_at IS NULL AND scope = 'apple_health'").bind(await sha256(tok)).first();
}

export const shortcutIngest = new Hono<{ Bindings: Env }>();      // mounted at /ingest/shortcut (device token)
shortcutIngest.post("/", async c => {
  const dev = await deviceFromRequest(c);
  // Metadata only (never the body): helps diagnose a Shortcut that "loses the connection".
  const h = (k: string) => (c.req.header(k) ?? "").slice(0, 80);
  await c.env.DB.prepare("INSERT INTO auth_event (id, kind, detail, created_at) VALUES (?,?,?,?)").bind(ulid(), "shortcut_attempt",
    JSON.stringify({ device: !!dev, auth: h("Authorization") ? "present" : "missing", ct: h("Content-Type"), len: h("Content-Length"), te: h("Transfer-Encoding"), ua: h("User-Agent") }), nowIso()).run();
  const owner = !dev && c.env.OWNER_TOKEN && timingSafeEqual((c.req.header("Authorization") ?? "").replace(/^Bearer /, ""), c.env.OWNER_TOKEN);
  if (!dev && !owner) return c.json({ error: "Unauthorized" }, 401);
  // Body: plain text, or JSON {"text": "..."}, or a form field "text" (whichever the Shortcut manages to send).
  const ct = c.req.header("Content-Type") ?? "";
  let body = await c.req.text();
  if (ct.includes("json")) { try { const j = JSON.parse(body); body = typeof j?.text === "string" ? j.text : body; } catch { /* treat as text */ } }
  else if (ct.includes("x-www-form-urlencoded")) body = new URLSearchParams(body).get("text") ?? body;
  if (body.length > MAX_BODY) return c.json({ error: "Too large" }, 413);
  const tz = c.env.TZ_DEFAULT ?? "America/New_York", today = localDate(new Date(), tz);
  const { days, rejected } = parseShortcutBody(body, tz);
  const dates = [...days.keys()].filter(d => d >= addDays(today, -MAX_DAYS) && d <= addDays(today, 1)).sort();
  const records = dates.map(d => {
    const v = days.get(d)!;
    const hasCore = ["kcal", "protein_g", "carbs_g", "fat_g"].every(k => v[k] != null);
    const completeness = d >= today ? "provisional" : !hasCore || (v.kcal ?? 0) < 500 ? "partial" : "complete";
    return { type: "nutrition_day" as const, external_id: `ah:nut:${d}`, local_date: d, completeness, source_ref: `shortcut ${d}`,
      kcal: v.kcal != null ? Math.round(v.kcal * 10) / 10 : null, protein_g: r1(v.protein_g), carbs_g: r1(v.carbs_g), fat_g: r1(v.fat_g),
      fiber_g: r1(v.fiber_g), water_ml: v.water_ml != null ? Math.round(v.water_ml) : null };
  });
  const sha = await sha256(body + "|" + today);
  const batch = Batch.safeParse({ source: "apple_health", job: { file_name: `shortcut-${today}`, file_sha256: sha, chunk: 0, of: 1 }, records, issues: [] });
  if (!batch.success) return c.json({ error: "Could not build a valid batch", details: batch.error.issues.slice(0, 5).map(i => i.message) }, 400);
  const res = records.length ? await ingestBatch(c.env, batch.data) : null;
  const summary = { at: nowIso(), days: records.map(r => ({ date: r.local_date, kcal: r.kcal, protein_g: r.protein_g, fiber_g: r.fiber_g, water_ml: r.water_ml, completeness: r.completeness })), rejected: rejected.length };
  if (dev) await c.env.DB.prepare("UPDATE device_token SET last_used_at = ?, last_payload_summary = ? WHERE id = ?").bind(nowIso(), JSON.stringify(summary), dev.id).run();
  return c.json({ ok: true, days: records.length, rejected: rejected.slice(0, 10), result: res ? { inserted: res.inserted, updated: res.updated, unchanged: res.unchanged, conflicts: res.conflicts, duplicate: res.duplicate_file } : null });
});

// ---------- management (mounted at /api/devices; owner session) ----------
export const devicesApi = new Hono<{ Bindings: Env }>();
devicesApi.get("/", async c => c.json({ devices: (await c.env.DB.prepare("SELECT id, name, scope, created_at, last_used_at, last_payload_summary, revoked_at FROM device_token ORDER BY created_at DESC").all()).results }));
devicesApi.post("/", async c => {
  const p = z.object({ name: z.string().trim().min(1).max(60).default("iPhone Shortcut") }).safeParse(await c.req.json().catch(() => ({})));
  const tok = "hyb_" + [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
  const id = ulid();
  await c.env.DB.prepare("INSERT INTO device_token (id, name, token_hash, scope, created_at) VALUES (?,?,?,?,?)").bind(id, p.success ? p.data.name : "iPhone Shortcut", await sha256(tok), "apple_health", nowIso()).run();
  return c.json({ id, token: tok, note: "Shown once. It can only send Apple Health data to HYBRID." }, 201);
});
devicesApi.delete("/:id", async c => {
  await c.env.DB.prepare("UPDATE device_token SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(nowIso(), c.req.param("id")).run();
  return c.json({ ok: true });
});
