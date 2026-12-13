// Phone reminders (D-041): weekly check-in (Sunday, plus one follow-up if it hasn't happened), training-day morning, evening log nudge.
// Sent by the hourly cron through Web Push to the home-screen app. Each reminder goes out at most once per local day (notification_log).
import { Hono } from "hono";
import { z } from "zod";
import * as A from "./analytics";
import { recoveryOn, sessionsOn, training } from "./training";
import { allowedEndpoint, sendPush, unb64u, vapid, type Message, type PushEnv } from "./webpush";
import { nowIso, ulid } from "./util";

export type NotifyEnv = PushEnv & { TZ_DEFAULT?: string; COACH_URL?: string };
export type Kind = "checkin" | "checkin_followup" | "morning" | "evening";
type Pref = { kind: string; enabled: number; hour: number };
type Sess = Awaited<ReturnType<typeof sessionsOn>>[number];
export const FOLLOWUP_HOUR = 18;
const tzOf = (env: NotifyEnv) => env.TZ_DEFAULT ?? "America/New_York";
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Local date, hour (0–23) and weekday (0 = Sunday) of `d` in `tz`. */
export function localParts(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour! % 24, weekday: DOW.indexOf(p.weekday!) };
}

/** Reminders due at this local hour. */
export function dueKinds(at: { hour: number; weekday: number }, prefs: Pref[]): Kind[] {
  const on = (k: string) => prefs.find(p => p.kind === k && p.enabled);
  const out: Kind[] = [], c = on("checkin"), m = on("morning"), e = on("evening");
  if (c && at.weekday === 0 && at.hour === c.hour) out.push("checkin");
  if (c && at.weekday === 0 && c.hour < FOLLOWUP_HOUR && at.hour === FOLLOWUP_HOUR) out.push("checkin_followup");
  if (m && at.hour === m.hour) out.push("morning");
  if (e && at.hour === e.hour) out.push("evening");
  return out;
}

const join = (xs: string[]) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
function line(s: Sess) {
  if (s.kind === "run") return `${s.title}: ${s.miles ?? "?"} mi easy, under your zone-2 heart-rate cap.`;
  if (s.kind === "cond") return "F45 class (optional).";
  if (s.main) return s.deload ? `${s.main.name}: deload, fixed weights, RPE ${s.main.rpe} or less.` : `${s.main.name}: work up to 1×${s.main.reps} at RPE ${s.main.rpe}, then back-offs.`;
  if (s.prim) return `${s.title}: ${s.prim} first${s.deload ? ", deload weights" : ""}.`;
  return `${s.title}.`;
}
/** Morning: what's on today. Nothing on a rest day or once everything is done. */
export function morningMessage(ss: Sess[], recovery: number | null): Message | null {
  const todo = ss.filter(s => s.status === "planned"), req = todo.filter(s => !s.optional), list = req.length ? req : todo;
  if (!list.length) return null;
  const low = recovery != null && recovery < 50 && list.some(s => s.kind === "lift");
  return { title: `Today: ${join(list.map(s => s.title))}`, tag: "morning", url: "/#train",
    body: (low ? `Recovery is ${recovery}%: the session has a low-recovery version. ` : "") + list.map(line).join(" ") };
}
/** Evening: required sessions today that aren't marked done or skipped. */
export function eveningMessage(ss: Sess[]): Message | null {
  const open = ss.filter(s => s.status === "planned" && !s.optional);
  if (!open.length) return null;
  return { title: "Log today's training", tag: "evening", url: "/#train",
    body: `${join(open.map(s => s.title))} ${open.length > 1 ? "aren't" : "isn't"} marked done yet. Log it, skip it, or move it to another day.` };
}
export function checkinMessage(week: { done: number; required: number } | null, url: string): Message {
  return { title: "Weekly check-in", tag: "checkin", url,
    body: week ? `${week.done} of ${week.required} training sessions done this week. Tap to review it and plan the next one with your coach.` : "Tap to review your week with your coach." };
}
export const followupMessage = (url: string): Message => ({ title: "Still time for your weekly check-in", tag: "checkin", url, body: "You haven't done this week's check-in yet. It takes about 10 minutes." });

async function compose(env: NotifyEnv, kind: Kind, date: string, now: Date): Promise<Message | null> {
  const coach = env.COACH_URL || "/#coach";
  if (kind === "morning") return morningMessage(await sessionsOn(env.DB, date), await recoveryOn(env.DB, date));
  if (kind === "evening") return eveningMessage(await sessionsOn(env.DB, date));
  if (kind === "checkin") {
    const r = await training.request(`/checkin?date=${date}`, undefined, env), j = r.ok ? await r.json() as any : null;
    const w = j?.weeks?.[j.weeks.length - 1];
    return checkinMessage(w ? { done: w.done, required: w.required } : null, coach);
  }
  // Follow-up only if no check-in or coaching summary was saved since yesterday morning.
  const since = new Date(now.getTime() - 30 * 3600_000).toISOString();
  const done = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM checkin WHERE created_at >= ?) + (SELECT COUNT(*) FROM coaching_note WHERE author = 'hybrid_ai' AND created_at >= ?) n`)
    .bind(since, since).first<any>();
  return done?.n ? null : followupMessage(coach);
}

const activeSubs = (db: D1Database) => db.prepare("SELECT id, endpoint, p256dh, auth FROM push_subscription WHERE revoked_at IS NULL").all<any>().then(r => r.results);
async function deliver(env: NotifyEnv, subs: any[], msg: Message) {
  const keys = await vapid(env), now = nowIso(); let sent = 0, failed = 0;
  for (const s of subs) {
    const r = await sendPush(env, s, msg, keys);
    if (r.status >= 200 && r.status < 300) { sent++; await env.DB.prepare("UPDATE push_subscription SET last_sent_at = ?, failures = 0, last_error = NULL WHERE id = ?").bind(now, s.id).run(); }
    else { failed++; await env.DB.prepare(`UPDATE push_subscription SET failures = failures + 1, last_error = ?${r.gone ? ", revoked_at = ?" : ""} WHERE id = ?`)
      .bind(r.status ? `HTTP ${r.status}` : "network", ...(r.gone ? [now] : []), s.id).run(); }
  }
  return { sent, failed };
}

/** Hourly job. */
export async function runReminders(env: NotifyEnv, now = new Date()) {
  const subs = await activeSubs(env.DB);
  if (!subs.length) return [];
  const at = localParts(now, tzOf(env));
  const prefs = (await env.DB.prepare("SELECT kind, enabled, hour FROM notification_pref").all<Pref>()).results;
  const out = [];
  for (const kind of dueKinds(at, prefs)) {
    const msg = await compose(env, kind, at.date, now); if (!msg) continue;
    // Claim the (kind, day) slot first, so a retried cron run can't send it twice.
    const id = ulid(), claim = await env.DB.prepare("INSERT OR IGNORE INTO notification_log (id, kind, local_date, title, body, created_at) VALUES (?,?,?,?,?,?)")
      .bind(id, kind, at.date, msg.title, msg.body, nowIso()).run();
    if (!claim.meta.changes) continue;
    const r = await deliver(env, subs, msg);
    await env.DB.prepare("UPDATE notification_log SET sent = ?, failed = ? WHERE id = ?").bind(r.sent, r.failed, id).run();
    out.push({ kind, ...r });
  }
  return out;
}

// ---------------- owner API (/api/notify, dashboard only) ----------------
export const notifyApi = new Hono<{ Bindings: NotifyEnv }>();
const bad = (c: any, msg: string, status = 400) => c.json({ error: msg }, status);
notifyApi.get("/", async c => {
  const db = c.env.DB;
  const [prefs, devices, recent] = await Promise.all([
    db.prepare("SELECT kind, enabled, hour FROM notification_pref").all<any>(),
    db.prepare("SELECT id, label, created_at, last_sent_at, last_error, failures FROM push_subscription WHERE revoked_at IS NULL ORDER BY created_at").all<any>(),
    db.prepare("SELECT kind, local_date, title, sent, failed, created_at FROM notification_log ORDER BY created_at DESC LIMIT 8").all<any>()]);
  let key: string | null = null, error: string | null = null;
  try { key = (await vapid(c.env)).publicKey; } catch { error = "Notifications need the server's encryption key (TOKEN_ENCRYPTION_KEY)."; }
  return c.json({ vapid_public_key: key, error, tz: tzOf(c.env), followup_hour: FOLLOWUP_HOUR,
    prefs: prefs.results.map(p => ({ ...p, enabled: !!p.enabled })), devices: devices.results, recent: recent.results });
});
const SubIn = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }), label: z.string().trim().max(60).optional() });
notifyApi.post("/subscriptions", async c => {
  const p = SubIn.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {endpoint, keys: {p256dh, auth}}.");
  const d = p.data;
  if (!allowedEndpoint(d.endpoint)) return bad(c, "That push service isn't supported.");
  try { if (unb64u(d.keys.p256dh).length !== 65 || unb64u(d.keys.auth).length !== 16) throw 0; } catch { return bad(c, "Invalid subscription keys."); }
  const now = nowIso();
  await c.env.DB.prepare(`INSERT INTO push_subscription (id, endpoint, p256dh, auth, label, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = COALESCE(excluded.label, push_subscription.label),
      revoked_at = NULL, failures = 0, last_error = NULL, updated_at = excluded.updated_at`).bind(ulid(), d.endpoint, d.keys.p256dh, d.keys.auth, d.label ?? null, now, now).run();
  const r = await c.env.DB.prepare("SELECT id FROM push_subscription WHERE endpoint = ?").bind(d.endpoint).first<any>();
  return c.json({ id: r.id }, 201);
});
notifyApi.post("/unsubscribe", async c => {
  const p = z.object({ endpoint: z.string().max(1000) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {endpoint}.");
  await c.env.DB.prepare("UPDATE push_subscription SET revoked_at = ? WHERE endpoint = ? AND revoked_at IS NULL").bind(nowIso(), p.data.endpoint).run();
  return c.json({ ok: true });
});
notifyApi.delete("/subscriptions/:id", async c => {
  const r = await c.env.DB.prepare("UPDATE push_subscription SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(nowIso(), c.req.param("id")).run();
  return r.meta.changes ? c.json({ ok: true }) : bad(c, "Unknown device.", 404);
});
notifyApi.put("/prefs", async c => {
  const p = z.object({ kind: z.enum(["checkin", "morning", "evening"]), enabled: z.boolean(), hour: z.number().int().min(0).max(23) }).strict().safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {kind, enabled, hour 0–23}.");
  await c.env.DB.prepare("UPDATE notification_pref SET enabled = ?, hour = ?, updated_at = ? WHERE kind = ?").bind(p.data.enabled ? 1 : 0, p.data.hour, nowIso(), p.data.kind).run();
  return c.json({ ok: true });
});
notifyApi.post("/test", async c => {
  const subs = await activeSubs(c.env.DB);
  if (!subs.length) return bad(c, "No device has notifications turned on yet.");
  return c.json(await deliver(c.env, subs, { title: "HYBRID", body: "Notifications are working on this device.", url: "/#settings", tag: "test" }));
});
