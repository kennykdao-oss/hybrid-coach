// Training tracker API (D-039). Owner-only (mounted under /api, which requires a passkey session or the owner token).
// Every number shown (suggested loads, back-offs, deload, pace, zone share) is computed here or in analytics/training.ts.
import { Hono } from "hono";
import { z } from "zod";
import * as A from "./analytics";
import { T } from "./analytics";
import { isIsoDate } from "./analytics/dates";
import { BLOCK_1, LIBRARY, type Lift, type Program, type Slot } from "./trainingProgram";
import { nowIso, ulid } from "./util";

type Env = { DB: D1Database; TZ_DEFAULT?: string };
type Unit = T.Unit;
export const training = new Hono<{ Bindings: Env }>();

const bad = (c: any, msg: string, status = 400) => c.json({ error: msg }, status);
const today = (env: Env) => A.localDate(new Date(), env.TZ_DEFAULT ?? "America/New_York");
const EVENT_KINDS = ["holiday", "travel", "busy"] as const;

// ---------------- loaders ----------------
type Block = { id: string; name: string; start_date: string; weeks: number; deload: number; program: Program; deload_json: string | null; status: string };
type Session = { id: string; block_id: string; week: number; slot: string; planned_date: string; scheduled_date: string; f45_only: number; status: string;
  main_skipped: number; low_recovery: number; short_version: number; finisher_done: number | null; run_miles_manual: number | null; notes: string | null };

const totalWeeks = (b: Block) => b.weeks + (b.deload ? 1 : 0);
const endDate = (b: Block) => A.addDays(b.start_date, totalWeeks(b) * 7 - 1);
const isDeload = (b: Block, week: number) => !!b.deload && week > b.weeks;
const slotOf = (b: Block, key: string) => b.program.slots.find(s => s.key === key) as Slot;

async function getBlock(db: D1Database, id: string): Promise<Block | null> {
  const r = await db.prepare("SELECT * FROM training_block WHERE id = ?").bind(id).first<any>();
  return r ? { ...r, program: JSON.parse(r.program_json) } : null;
}
/** The block covering `date`, else the next one to start, else the most recent. Cancelled blocks are ignored. */
async function currentBlock(db: D1Database, date: string): Promise<Block | null> {
  const rows = (await db.prepare("SELECT id, start_date, weeks, deload FROM training_block WHERE status != 'cancelled' ORDER BY start_date").all<any>()).results;
  const end = (r: any) => A.addDays(r.start_date, (r.weeks + (r.deload ? 1 : 0)) * 7 - 1);
  const pick = rows.find(r => r.start_date <= date && date <= end(r)) ?? rows.find(r => r.start_date > date) ?? rows[rows.length - 1];
  return pick ? getBlock(db, pick.id) : null;
}
async function unitPref(db: D1Database): Promise<Unit> {
  return ((await db.prepare("SELECT display_weight_unit u FROM user_profile WHERE id = 'owner'").first<any>())?.u as Unit) ?? "lb";
}
const unitOf = async (c: any): Promise<Unit> => { const q = c.req.query("unit"); return q === "kg" || q === "lb" ? q : unitPref(c.env.DB); };
async function conditioning(db: D1Database, blockId: string) {
  const rows = (await db.prepare("SELECT week, conditioning FROM training_week WHERE block_id = ?").bind(blockId).all<any>()).results;
  return new Map<number, "own" | "f45">(rows.map(r => [r.week, r.conditioning]));
}
async function sessionsOf(db: D1Database, blockId: string): Promise<Session[]> {
  return (await db.prepare("SELECT * FROM training_session WHERE block_id = ? ORDER BY week, scheduled_date").bind(blockId).all<Session>()).results;
}
async function changesOf(db: D1Database, blockId: string, slot: string): Promise<T.Change[]> {
  return (await db.prepare("SELECT * FROM training_exercise_change WHERE block_id = ? AND slot = ? AND reverted_at IS NULL ORDER BY created_at, rowid").bind(blockId, slot).all<any>())
    .results.map(r => ({ scope: r.scope, from_week: r.from_week, session_id: r.session_id, op: r.op, exercise_key: r.exercise_key, data: r.data_json ? JSON.parse(r.data_json) : null }));
}
async function events(db: D1Database, from: string, to: string) {
  return (await db.prepare(`SELECT id, kind, title, start_date, COALESCE(end_date, start_date) end_date FROM context_item
      WHERE source_id = 'owner' AND kind IN ('holiday','travel','busy') AND start_date <= ? AND COALESCE(end_date, start_date) >= ? ORDER BY start_date`)
    .bind(to, from).all<any>()).results;
}
const visible = (s: Session, cond: Map<number, string>) => !s.f45_only || cond.get(s.week) === "f45";

/** Training/rest day types from the schedule, with the owner's manual day overrides winning. Used by every nutrition view. */
export async function dayTypeOverrides(db: D1Database, from: string, to: string): Promise<Map<string, A.DayType>> {
  const [ss, ov] = await Promise.all([
    db.prepare(`SELECT s.scheduled_date, s.status, s.f45_only, COALESCE(w.conditioning, 'own') cond FROM training_session s JOIN training_block b ON b.id = s.block_id
      LEFT JOIN training_week w ON w.block_id = s.block_id AND w.week = s.week WHERE b.status != 'cancelled' AND s.scheduled_date BETWEEN ? AND ?`).bind(from, to).all<any>(),
    db.prepare("SELECT local_date, day_type FROM day_override WHERE local_date BETWEEN ? AND ?").bind(from, to).all<any>()]);
  // Days inside a block with nothing scheduled are rest days.
  const blocks = (await db.prepare("SELECT start_date, weeks, deload FROM training_block WHERE status != 'cancelled' AND start_date <= ?").bind(to).all<any>()).results;
  const m = new Map<string, A.DayType>();
  for (const b of blocks) for (const d of A.dateRange(b.start_date > from ? b.start_date : from, A.addDays(b.start_date, (b.weeks + (b.deload ? 1 : 0)) * 7 - 1)))
    if (d <= to) m.set(d, "rest");
  for (const [d, t] of T.scheduleDayTypes(ss.results.map(s => ({ scheduled_date: s.scheduled_date, status: s.status, visible: !s.f45_only || s.cond === "f45" })))) m.set(d, t);
  for (const o of ov.results) m.set(o.local_date, o.day_type);
  return m;
}

// ---------------- WHOOP ----------------
export const family = (sport: string | null) => {
  const s = (sport ?? "").toLowerCase();
  if (/run|jog|track/.test(s)) return "run";
  if (/weight|lift|strength|powerlift|bodybuild/.test(s)) return "lift";
  if (/functional|f45|hiit|crossfit|circuit|boot|hyrox|interval/.test(s)) return "cond";
  return "other";
};
type Whoop = { id: string; sport: string | null; start_at: string | null; minutes: number | null; strain: number | null; avg_hr: number | null; max_hr: number | null;
  miles: number | null; pace_s_per_mi: number | null; zones: ReturnType<typeof T.zoneShare> };
/** Matches each session to the WHOOP activity of the same kind on its scheduled day (longest first; each activity used once). */
async function whoopFor(db: D1Database, ss: { id: string; scheduled_date: string; kind: string }[]) {
  const out = new Map<string, Whoop>(); if (!ss.length) return out;
  const dates = ss.map(s => s.scheduled_date).sort();
  const rows = (await db.prepare("SELECT * FROM whoop_workout WHERE local_date BETWEEN ? AND ?").bind(dates[0], dates[dates.length - 1]).all<any>()).results;
  const secs = (r: any) => (r.start_at && r.end_at ? (Date.parse(r.end_at) - Date.parse(r.start_at)) / 1000 : 0);
  rows.sort((a, b) => secs(b) - secs(a));
  const used = new Set<string>();
  for (const s of ss) {
    const r = rows.find(r => !used.has(r.id) && r.local_date === s.scheduled_date && family(r.sport_name) === s.kind); if (!r) continue;
    used.add(r.id); const sec = secs(r) || null;
    out.set(s.id, { id: r.id, sport: r.sport_name, start_at: r.start_at, minutes: sec ? Math.round(sec / 60) : null, strain: r.strain != null ? A.round(r.strain, 1) : null,
      avg_hr: r.avg_hr != null ? Math.round(r.avg_hr) : null, max_hr: r.max_hr != null ? Math.round(r.max_hr) : null,
      miles: r.distance_m != null ? A.round(r.distance_m / T.M_PER_MILE, 2) : null, pace_s_per_mi: T.pace(sec, r.distance_m),
      zones: T.zoneShare(r.zones_json ? JSON.parse(r.zones_json) : null) });
  }
  return out;
}
export async function recoveryOn(db: D1Database, date: string) {
  const r = await db.prepare("SELECT r.recovery_score s FROM whoop_recovery r JOIN whoop_cycle c ON c.id = r.cycle_id WHERE c.local_date = ? AND r.recovery_score IS NOT NULL").bind(date).first<any>();
  return r ? Math.round(r.s) : null;
}

// ---------------- history (logged sets) ----------------
async function topSets(db: D1Database, blockId: string, lift: Lift, b: Block) {
  const slots = b.program.slots.filter(s => s.main === lift).map(s => s.key);
  if (!slots.length) return [];
  const rows = (await db.prepare(`SELECT s.week, t.weight_kg, t.reps, t.rpe FROM training_set t JOIN training_session s ON s.id = t.session_id
      WHERE s.block_id = ? AND s.slot IN (${slots.map(() => "?").join(",")}) AND t.exercise_key = 'main' AND t.kind = 'top' AND t.weight_kg IS NOT NULL ORDER BY s.week`)
    .bind(blockId, ...slots).all<any>()).results;
  return rows.map(r => ({ week: r.week, kg: r.weight_kg, reps: r.reps, rpe: r.rpe })) as T.TopSet[];
}
async function lastWork(db: D1Database, key: string, before: string) {
  const r = await db.prepare(`SELECT s.week, s.scheduled_date, MAX(t.weight_kg) kg, MAX(t.reps) reps FROM training_set t JOIN training_session s ON s.id = t.session_id
      WHERE t.exercise_key = ? AND t.kind = 'work' AND t.weight_kg IS NOT NULL AND s.scheduled_date < ? GROUP BY s.id ORDER BY s.scheduled_date DESC LIMIT 1`).bind(key, before).first<any>();
  return r ? { week: r.week as number, date: r.scheduled_date as string, kg: r.kg as number, reps: r.reps as number | null } : null;
}
/** Deload loads (kg) per main lift: 60% of the best top set from the training weeks. Frozen once the deload week has started. */
async function deloadLoads(db: D1Database, b: Block, date: string) {
  if (b.deload_json) return JSON.parse(b.deload_json) as Record<Lift, { kg: number | null; from: T.TopSet | null }>;
  const out = {} as Record<Lift, { kg: number | null; from: T.TopSet | null }>;
  for (const l of Object.keys(b.program.main) as Lift[]) {
    const best = T.bestTop((await topSets(db, b.id, l, b)).filter(t => t.week <= b.weeks));
    out[l] = { kg: best ? best.kg * b.program.deload.pct : null, from: best };
  }
  if (b.deload && date >= A.addDays(b.start_date, b.weeks * 7))
    await db.prepare("UPDATE training_block SET deload_json = ?, updated_at = ? WHERE id = ? AND deload_json IS NULL").bind(JSON.stringify(out), nowIso(), b.id).run();
  return out;
}

// ---------------- routes: block ----------------
training.get("/current", async c => {
  const db = c.env.DB, t = today(c.env), unit = await unitOf(c), b = await currentBlock(db, t);
  const base = { today: t, unit, library: LIBRARY };
  if (!b) return c.json({ ...base, block: null, next_monday: A.addDays(t, (8 - A.weekday(t)) % 7 || 7), program: summarizeProgram(BLOCK_1) });
  const cond = await conditioning(db, b.id), pos = T.blockPos(b.start_date, totalWeeks(b), t);
  return c.json({ ...base, block: { id: b.id, name: b.name, start_date: b.start_date, end_date: endDate(b), status: b.status, today: pos,
    weeks: Array.from({ length: totalWeeks(b) }, (_, i) => ({ n: i + 1, start: A.addDays(b.start_date, i * 7), deload: isDeload(b, i + 1),
      rpe: isDeload(b, i + 1) ? b.program.deload.rpe : b.program.weeks[i]!.rpe, tag: isDeload(b, i + 1) ? `${Math.round(b.program.deload.pct * 100)}% · fixed` : b.program.weeks[i]!.tag,
      conditioning: cond.get(i + 1) ?? "own" })),
    program: summarizeProgram(b.program) } });
});
function summarizeProgram(p: Program) {
  return { weeks: p.weeks, deload: p.deload, backoff_pct: p.backoff_pct, main: p.main, slots: p.slots.map(s => ({ ...s })) };
}

const NewBlock = z.object({ start_date: z.string().refine(isIsoDate), name: z.string().trim().min(1).max(60).optional() });
training.post("/blocks", async c => {
  const p = NewBlock.safeParse(await c.req.json().catch(() => null));
  if (!p.success || A.weekday(p.data.start_date) !== 1) return bad(c, "Send {start_date} on a Monday (YYYY-MM-DD).");
  const db = c.env.DB, prog = BLOCK_1, total = prog.weeks.length + 1, start = p.data.start_date, end = A.addDays(start, total * 7 - 1);
  const clash = (await db.prepare("SELECT start_date, weeks, deload FROM training_block WHERE status != 'cancelled'").all<any>()).results
    .some(r => r.start_date <= end && start <= A.addDays(r.start_date, (r.weeks + (r.deload ? 1 : 0)) * 7 - 1));
  if (clash) return bad(c, "Another block already covers some of those dates.", 409);
  const count = (await db.prepare("SELECT COUNT(*) n FROM training_block").first<any>())?.n ?? 0;
  const id = ulid(), now = nowIso(), S: D1PreparedStatement[] = [];
  S.push(db.prepare("INSERT INTO training_block (id, name, start_date, weeks, deload, program_json, status, origin, created_at, updated_at) VALUES (?,?,?,?,1,?, 'active', 'owner', ?, ?)")
    .bind(id, p.data.name ?? `Block ${count + 1}`, start, prog.weeks.length, JSON.stringify(prog), now, now));
  for (let w = 1; w <= total; w++) {
    const f45 = prog.f45_weeks.includes(w);
    S.push(db.prepare("INSERT INTO training_week (block_id, week, conditioning, updated_at) VALUES (?,?,?,?)").bind(id, w, f45 ? "f45" : "own", now));
    for (const s of prog.slots) {
      const d = T.blockDate(start, w, f45 && s.f45_day != null ? s.f45_day : s.day);
      S.push(db.prepare(`INSERT INTO training_session (id, block_id, week, slot, planned_date, scheduled_date, f45_only, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(ulid(), id, w, s.key, d, d, s.f45_only ? 1 : 0, now, now));
    }
  }
  await db.batch(S);
  return c.json({ id, start_date: start, end_date: end }, 201);
});

training.put("/unit", async c => {
  const p = z.object({ unit: z.enum(["lb", "kg"]) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {unit: 'lb'|'kg'}.");
  const now = nowIso();
  await c.env.DB.prepare(`INSERT INTO user_profile (id, display_weight_unit, created_at, updated_at) VALUES ('owner', ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET display_weight_unit = excluded.display_weight_unit, updated_at = excluded.updated_at`).bind(p.data.unit, now, now).run();
  return c.json({ unit: p.data.unit });
});

training.put("/blocks/:id/weeks/:week", async c => {
  const db = c.env.DB, b = await getBlock(db, c.req.param("id")), w = +c.req.param("week");
  const p = z.object({ conditioning: z.enum(["own", "f45"]) }).safeParse(await c.req.json().catch(() => null));
  if (!b || !Number.isInteger(w) || w < 1 || w > totalWeeks(b)) return bad(c, "Unknown block or week.", 404);
  if (!p.success) return bad(c, "Send {conditioning: 'own'|'f45'}.");
  const now = nowIso(), S = [db.prepare("UPDATE training_week SET conditioning = ?, updated_at = ? WHERE block_id = ? AND week = ?").bind(p.data.conditioning, now, b.id, w)];
  // Sessions whose day depends on F45 (the long run) follow, unless the owner already moved them.
  for (const s of b.program.slots.filter(s => s.f45_day != null)) {
    const d = T.blockDate(b.start_date, w, p.data.conditioning === "f45" ? s.f45_day! : s.day);
    S.push(db.prepare("UPDATE training_session SET scheduled_date = CASE WHEN scheduled_date = planned_date THEN ? ELSE scheduled_date END, planned_date = ?, updated_at = ? WHERE block_id = ? AND week = ? AND slot = ?")
      .bind(d, d, now, b.id, w, s.key));
  }
  await db.batch(S);
  return c.json({ ok: true });
});

// ---------------- routes: week ----------------
training.get("/blocks/:id/weeks/:week", async c => {
  const db = c.env.DB, b = await getBlock(db, c.req.param("id")), w = +c.req.param("week"), unit = await unitOf(c);
  if (!b || !Number.isInteger(w) || w < 1 || w > totalWeeks(b)) return bad(c, "Unknown block or week.", 404);
  const cond = await conditioning(db, b.id), from = T.blockDate(b.start_date, w, 0), to = A.addDays(from, 6), dl = isDeload(b, w);
  const all = (await sessionsOf(db, b.id)).filter(s => s.week === w && visible(s, cond));
  const [wh, evs, dts, dloads] = await Promise.all([whoopFor(db, all.map(s => ({ id: s.id, scheduled_date: s.scheduled_date, kind: slotOf(b, s.slot).kind }))),
    events(db, from, to), dayTypeOverrides(db, from, to), dl ? deloadLoads(db, b, today(c.env)) : Promise.resolve(null)]);
  const card = (s: Session) => {
    const sl = slotOf(b, s.slot), x = wh.get(s.id), m = sl.main ? b.program.main[sl.main] : null;
    return { id: s.id, slot: s.slot, kind: sl.kind, title: sl.title, status: s.status, optional: !!sl.optional, date: s.scheduled_date, moved: s.scheduled_date !== s.planned_date,
      main: m ? (dl ? { name: m.name, sets: m.dl[0], reps: m.dl[1], value: T.plate(dloads![sl.main!].kg, unit), deload: true }
        : { name: m.name, top_reps: m.top[w - 1], rpe: b.program.weeks[w - 1]!.rpe, skipped: !!s.main_skipped }) : null,
      prim: sl.prim ? { name: sl.prim.name, sets: dl ? b.program.deload.acc_sets : sl.prim.sets[w - 1], reps: dl ? "8" : sl.prim.reps[w - 1] } : null,
      planned_miles: sl.miles?.[w - 1] ?? null, whoop: x ? { strain: x.strain, miles: x.miles, minutes: x.minutes } : null };
  };
  const cards = all.map(card), done = all.filter(s => s.status === "done" && !slotOf(b, s.slot).optional).length;
  const required = all.filter(s => !slotOf(b, s.slot).optional).length;
  const miles = all.filter(s => slotOf(b, s.slot).kind === "run").reduce((a, s) => a + (wh.get(s.id)?.miles ?? s.run_miles_manual ?? 0), 0);
  return c.json({ unit, week: w, deload: dl, conditioning: cond.get(w) ?? "own", rpe: dl ? b.program.deload.rpe : b.program.weeks[w - 1]!.rpe,
    days: A.dateRange(from, to).map(d => ({ date: d, day_type: dts.get(d) ?? "rest", events: evs.filter(e => e.start_date <= d && d <= e.end_date).map(e => ({ id: e.id, kind: e.kind, title: e.title })),
      sessions: cards.filter(x => x.date === d) })),
    collisions: T.collisions(all.filter(s => !slotOf(b, s.slot).optional), evs).map(x => ({ id: x.session.id, title: slotOf(b, x.session.slot).title, date: x.session.scheduled_date, events: x.events })),
    stats: { done, required, miles: miles ? A.round(miles, 1) : null, planned_miles: b.program.slots.reduce((a, s) => a + (s.miles?.[w - 1] ?? 0), 0) } });
});

// ---------------- routes: session ----------------
async function loadSession(db: D1Database, id: string) {
  const s = await db.prepare("SELECT * FROM training_session WHERE id = ?").bind(id).first<Session>();
  if (!s) return null;
  const b = (await getBlock(db, s.block_id))!;
  return { s, b, slot: slotOf(b, s.slot) };
}
async function accessoriesFor(db: D1Database, b: Block, s: Session, sl: Slot) {
  return T.applyChanges(sl.acc ?? [], await changesOf(db, b.id, sl.key), s.week, s.id);
}

training.get("/sessions/:id", async c => {
  const db = c.env.DB, x = await loadSession(db, c.req.param("id")), unit = await unitOf(c);
  if (!x) return bad(c, "Unknown session.", 404);
  const { s, b, slot } = x, w = s.week, dl = isDeload(b, w), P = b.program, cond = (await conditioning(db, b.id)).get(w) ?? "own";
  const sets = (await db.prepare("SELECT exercise_key, kind, set_index, weight_kg, reps, rpe, done FROM training_set WHERE session_id = ?").bind(s.id).all<any>()).results;
  const logged = (key: string, kind: string) => sets.filter(r => r.exercise_key === key && r.kind === kind).sort((a, b) => a.set_index - b.set_index)
    .map(r => ({ i: r.set_index, value: T.show(r.weight_kg, unit), reps: r.reps, rpe: r.rpe, done: !!r.done }));
  const [rec, whMap] = await Promise.all([recoveryOn(db, s.scheduled_date), whoopFor(db, [{ id: s.id, scheduled_date: s.scheduled_date, kind: slot.kind }])]);
  const low = !!s.low_recovery, rpe = dl ? P.deload.rpe : P.weeks[w - 1]!.rpe;
  let main = null;
  if (slot.main) {
    const m = P.main[slot.main], tops = await topSets(db, b.id, slot.main, b);
    if (dl) {
      const d = (await deloadLoads(db, b, today(c.env)))[slot.main];
      main = { key: "main", lift: slot.main, name: m.name, deload: { sets: m.dl[0], reps: m.dl[1], value: T.plate(d.kg, unit), locked: true,
        from: d.from ? { week: d.from.week, value: T.show(d.from.kg, unit), reps: d.from.reps } : null, pct: P.deload.pct }, logged: { work: logged("main", "backoff") } };
    } else {
      const last = [...tops].reverse().find(t => t.week < w) ?? null;
      const sug = T.suggestTop(last, last ? P.weeks[last.week - 1]!.rpe : null, m.lower, unit);
      const todayTop = sets.find(r => r.exercise_key === "main" && r.kind === "top" && r.weight_kg != null)?.weight_kg ?? null;
      const planKg = todayTop ?? (sug.value != null ? T.toKg(sug.value, unit) : null);
      const [boSets, boReps] = m.bo[w - 1]!;
      main = { key: "main", lift: slot.main, name: m.name,
        top: { reps: m.top[w - 1], rpe: low ? Math.min(7, rpe) : rpe, suggest: sug, last: last ? { week: last.week, value: T.show(last.kg, unit), reps: last.reps, rpe: last.rpe } : null },
        backoff: { sets: low ? Math.min(2, boSets) : boSets, reps: boReps, pct: P.backoff_pct, value: T.backoff(planKg, unit, P.backoff_pct), from_logged_top: todayTop != null },
        warmups: T.warmups(planKg, unit), logged: { warmup: logged("main", "warmup"), top: logged("main", "top")[0] ?? null, backoff: logged("main", "backoff") } };
    }
  }
  const work = async (key: string, name: string, nSets: number, reps: string, rpeTxt: string, opt: boolean, added = false) => {
    const last = await lastWork(db, key, s.scheduled_date);
    return { key, name, sets: nSets, reps, rpe: rpeTxt, opt, added, ss: ssOf.get(key) ?? null, last: last ? { week: last.week, date: last.date, value: T.show(last.kg, unit), reps: last.reps } : null,
      placeholder: last ? T.plate(dl ? last.kg * P.deload.pct : last.kg, unit) : null, locked: dl && !!last, logged: logged(key, "work") };
  };
  const accList = await accessoriesFor(db, b, s, slot), ssOf = new Map(accList.map(a => [a.key, a.ss ?? null]));
  const prim = slot.prim ? await work("prim", slot.prim.name, dl ? P.deload.acc_sets : slot.prim.sets[w - 1]!, dl ? "8" : slot.prim.reps[w - 1]!, dl ? `≤ ${P.deload.rpe}` : String(rpe), false) : null;
  const accs = [];
  for (const a of accList)
    accs.push(await work(a.key, a.name, dl ? Math.min(P.deload.acc_sets, a.sets[P.weeks.length - 1] ?? 2) : a.sets[Math.min(w, a.sets.length) - 1]!, dl ? a.reps : a.reps, dl ? `≤ ${P.deload.rpe}` : a.rpe, a.opt, !!a.added));
  const finisherOff = !slot.fin ? null : dl ? "deload" : cond === "f45" ? "f45" : low ? "low_recovery" : null;
  const wh = whMap.get(s.id) ?? null;
  return c.json({ id: s.id, block_id: b.id, week: w, deload: dl, slot: s.slot, kind: slot.kind, title: slot.title, date: s.scheduled_date, planned_date: s.planned_date,
    block: { start_date: b.start_date, end_date: endDate(b) }, status: s.status, unit, conditioning: cond, rpe,
    flags: { main_skipped: !!s.main_skipped, low_recovery: low, short_version: !!s.short_version },
    recovery: rec, low_recovery_suggested: rec != null && rec < T.LOW_RECOVERY && !dl, main, prim, accessories: accs,
    finisher: slot.fin && !finisherOff ? { name: slot.fin.name, unit: slot.fin.unit, target: slot.fin.by[w - 1], done: s.finisher_done } : null, finisher_off: finisherOff,
    run: slot.kind === "run" ? { planned_miles: slot.miles?.[w - 1] ?? null, cue: slot.cue, manual_miles: s.run_miles_manual } : null,
    whoop: wh, notes: s.notes, library: LIBRARY });
});

const SetIn = z.object({ exercise_key: z.string().min(1).max(40), kind: z.enum(["warmup", "top", "backoff", "work"]), set_index: z.number().int().min(0).max(19),
  weight: z.number().min(0).max(1100).nullable(), reps: z.number().int().min(0).max(100).nullable(), rpe: z.number().min(1).max(10).nullable().default(null),
  done: z.boolean().default(false), unit: z.enum(["lb", "kg"]) });
training.put("/sessions/:id/sets", async c => {
  const db = c.env.DB, x = await loadSession(db, c.req.param("id"));
  if (!x) return bad(c, "Unknown session.", 404);
  const p = SetIn.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {exercise_key, kind, set_index, weight|null, reps|null, rpe|null, done, unit}.");
  const d = p.data, { s, b, slot } = x;
  // The exercise must belong to this session; main-lift kinds only on the main lift.
  let name: string | undefined;
  if (d.exercise_key === "main") name = slot.main && d.kind !== "work" ? b.program.main[slot.main].name : undefined;
  else if (d.exercise_key === "prim") name = slot.prim && d.kind === "work" ? slot.prim.name : undefined;
  else if (d.kind === "work") name = (await accessoriesFor(db, b, s, slot)).find(a => a.key === d.exercise_key)?.name;
  if (!name) return bad(c, "That exercise isn't part of this session.");
  const kg = d.weight == null ? null : T.toKg(d.weight, d.unit), now = nowIso();
  if (kg != null && kg > 500) return bad(c, "Weight out of range.");
  await db.prepare(`INSERT INTO training_set (id, session_id, exercise_key, exercise_name, kind, set_index, weight_kg, reps, rpe, done, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (session_id, exercise_key, kind, set_index) DO UPDATE SET weight_kg=excluded.weight_kg, reps=excluded.reps, rpe=excluded.rpe, done=excluded.done, exercise_name=excluded.exercise_name, updated_at=excluded.updated_at`)
    .bind(ulid(), s.id, d.exercise_key, name, d.kind, d.set_index, kg, d.reps, d.rpe, d.done ? 1 : 0, now, now).run();
  return c.json({ ok: true, weight_kg: kg });
});

const Patch = z.object({ scheduled_date: z.string().refine(isIsoDate).optional(), status: z.enum(["planned", "done", "skipped"]).optional(),
  main_skipped: z.boolean().optional(), low_recovery: z.boolean().optional(), short_version: z.boolean().optional(),
  finisher_done: z.number().min(0).max(100).nullable().optional(), run_miles_manual: z.number().min(0).max(100).nullable().optional(), notes: z.string().max(1000).nullable().optional() }).strict();
training.patch("/sessions/:id", async c => {
  const db = c.env.DB, x = await loadSession(db, c.req.param("id"));
  if (!x) return bad(c, "Unknown session.", 404);
  const p = Patch.safeParse(await c.req.json().catch(() => null));
  if (!p.success || !Object.keys(p.data).length) return bad(c, "Nothing to change.");
  const { s, b } = x, d = p.data, now = nowIso();
  if (d.scheduled_date && (d.scheduled_date < b.start_date || d.scheduled_date > endDate(b))) return bad(c, "Move it to a day inside this block.");
  const cols: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) cols[k] = typeof v === "boolean" ? (v ? 1 : 0) : v;
  if (d.status === "done") cols.completed_at = now; else if (d.status) cols.completed_at = null;
  const S = [db.prepare(`UPDATE training_session SET ${Object.keys(cols).map(k => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).bind(...Object.values(cols), now, s.id)];
  // Reschedules and status changes go to the append-only audit log.
  for (const f of ["scheduled_date", "status"] as const) if (d[f] !== undefined && d[f] !== (s as any)[f])
    S.push(db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(ulid(), "training_session", s.id, f, String((s as any)[f]), String(d[f]), f === "scheduled_date" ? "moved" : "status", "owner", now));
  await db.batch(S);
  return c.json({ ok: true });
});

const ExData = z.object({ name: z.string().trim().min(1).max(80), sets: z.number().int().min(1).max(10), reps: z.string().trim().min(1).max(20),
  rpe: z.string().trim().max(10).default(""), opt: z.boolean().default(false),
  superset_with: z.string().min(1).max(40).nullable().optional() });   // another exercise's key in this session, or null to leave a superset
const ExIn = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), scope: z.enum(["session", "block"]), data: ExData }),
  z.object({ op: z.literal("edit"), scope: z.enum(["session", "block"]), exercise_key: z.string().min(1).max(40), data: ExData }),
  z.object({ op: z.literal("remove"), scope: z.enum(["session", "block"]), exercise_key: z.string().min(1).max(40) })]);
training.post("/sessions/:id/exercises", async c => {
  const db = c.env.DB, x = await loadSession(db, c.req.param("id"));
  if (!x) return bad(c, "Unknown session.", 404);
  if (x.slot.kind !== "lift") return bad(c, "Only lift sessions have exercises to change.");
  const p = ExIn.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {op, scope, exercise_key?, data: {name, sets 1–10, reps, rpe, opt}}.");
  const d = p.data, { s, b, slot } = x, now = nowIso(), list = await accessoriesFor(db, b, s, slot);
  const cur = d.op === "add" ? null : list.find(a => a.key === d.exercise_key);
  if (d.op !== "add" && !cur) return bad(c, "That exercise isn't in this session.", 404);
  const row = (op: string, key: string, data: unknown) => { const id = ulid();
    return { id, st: db.prepare(`INSERT INTO training_exercise_change (id, block_id, slot, scope, session_id, from_week, op, exercise_key, data_json, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?, 'owner', ?)`)
      .bind(id, b.id, slot.key, d.scope, d.scope === "session" ? s.id : null, s.week, op, key, data ? JSON.stringify(data) : null, now) }; };
  // Superset: join the partner's group, or start one named after the partner (the partner joins it too).
  let ss: string | null | undefined, partnerEdit: { key: string; data: unknown } | null = null;
  if (d.op !== "remove") {
    const w = d.data.superset_with;
    if (w === null) ss = null;
    else if (w === undefined) ss = cur?.ss ?? null;
    else {
      const partner = list.find(a => a.key === w);
      if (!partner || partner.key === cur?.key) return bad(c, "Pick another exercise from this session to superset with.");
      ss = partner.ss ?? "ss_" + partner.key;
      if (!partner.ss) partnerEdit = { key: partner.key, data: { name: partner.name, sets: partner.sets, reps: partner.reps, rpe: partner.rpe, opt: partner.opt, ss } };
    }
  }
  const ex = (v: z.infer<typeof ExData>) => ({ name: v.name, sets: Array(Math.max(b.program.weeks.length, 4)).fill(v.sets), reps: v.reps, rpe: v.rpe, opt: v.opt, ss: ss ?? null });
  const out: { id: string; st: D1PreparedStatement }[] = [];
  if (partnerEdit) out.push(row("edit", partnerEdit.key, partnerEdit.data));
  if (d.op === "add") out.push(row("add", "x" + ulid().toLowerCase(), ex(d.data)));
  else if (d.op === "remove") out.push(row("remove", cur!.key, null));
  else if (cur!.name.toLowerCase() !== d.data.name.toLowerCase()) {
    // A rename is a swap: the new exercise starts its own history.
    out.push(row("remove", cur!.key, null)); out.push(row("add", "x" + ulid().toLowerCase(), ex(d.data)));
  } else out.push(row("edit", cur!.key, ex(d.data)));
  await db.batch(out.map(o => o.st));
  return c.json({ change_ids: out.map(o => o.id) }, 201);
});
training.post("/changes/revert", async c => {
  const p = z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(5) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {ids: [...]}.");
  const db = c.env.DB, now = nowIso();
  await db.batch(p.data.ids.map(id => db.prepare("UPDATE training_exercise_change SET reverted_at = ? WHERE id = ? AND reverted_at IS NULL").bind(now, id)));
  return c.json({ ok: true });
});

// ---------------- routes: events (holidays, trips, busy stretches) ----------------
training.get("/events", async c => {
  const t = today(c.env);
  return c.json({ events: await events(c.env.DB, A.addDays(t, -30), A.addDays(t, 400)) });
});
const EventIn = z.object({ title: z.string().trim().min(1).max(80), start_date: z.string().refine(isIsoDate), end_date: z.string().refine(isIsoDate).nullable().optional(),
  kind: z.enum(EVENT_KINDS) });
training.post("/events", async c => {
  const p = EventIn.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {title, start_date, end_date?, kind: holiday|travel|busy}.");
  const d = p.data, end = d.end_date ?? d.start_date;
  if (end < d.start_date || A.diffDays(d.start_date, end) > 90) return bad(c, "The end date must be on or after the start, within 90 days.");
  const id = ulid(), now = nowIso();
  await c.env.DB.prepare(`INSERT INTO context_item (id, kind, title, start_date, end_date, source_id, source_ref, confirmed, created_at, updated_at) VALUES (?,?,?,?,?, 'owner', ?, 1, ?, ?)`)
    .bind(id, d.kind, d.title, d.start_date, end, "event:" + id, now, now).run();
  return c.json({ id }, 201);
});
training.delete("/events/:id", async c => {
  const r = await c.env.DB.prepare("DELETE FROM context_item WHERE id = ? AND source_id = 'owner' AND kind IN ('holiday','travel','busy')").bind(c.req.param("id")).run();
  return r.meta.changes ? c.json({ ok: true }) : bad(c, "Unknown event.", 404);
});

// ---------------- routes: block summary ----------------
/** Top set per training week for each main lift (target RPE alongside), plus the 60% deload load. */
async function liftProgress(db: D1Database, b: Block, unit: Unit, date: string) {
  const dloads = b.deload ? await deloadLoads(db, b, date) : null;
  const lifts = [];
  for (const l of Object.keys(b.program.main) as Lift[]) {
    const tops = await topSets(db, b.id, l, b);
    lifts.push({ lift: l, name: b.program.main[l].name, weeks: Array.from({ length: b.weeks }, (_, i) => { const t = tops.find(x => x.week === i + 1);
        return { week: i + 1, value: t ? T.show(t.kg, unit) : null, reps: t?.reps ?? null, rpe: t?.rpe ?? null, target_rpe: b.program.weeks[i]!.rpe,
          rpe_vs_target: t?.rpe != null ? A.round(t.rpe - b.program.weeks[i]!.rpe, 1) : null }; }),
      deload: dloads ? { value: T.plate(dloads[l].kg, unit), locked: !!b.deload_json } : null });
  }
  return lifts;
}
training.get("/blocks/:id/summary", async c => {
  const db = c.env.DB, b = await getBlock(db, c.req.param("id")), unit = await unitOf(c);
  if (!b) return bad(c, "Unknown block.", 404);
  const cond = await conditioning(db, b.id), ss = (await sessionsOf(db, b.id)).filter(s => visible(s, cond));
  const wh = await whoopFor(db, ss.map(s => ({ id: s.id, scheduled_date: s.scheduled_date, kind: slotOf(b, s.slot).kind })));
  const lifts = await liftProgress(db, b, unit, today(c.env));
  const weeks = Array.from({ length: totalWeeks(b) }, (_, i) => { const w = i + 1, ws = ss.filter(s => s.week === w), req = ws.filter(s => !slotOf(b, s.slot).optional);
    const runs = ws.filter(s => slotOf(b, s.slot).kind === "run");
    return { week: w, done: req.filter(s => s.status === "done").length, required: req.length, skipped: req.filter(s => s.status === "skipped").length,
      miles: runs.some(s => wh.get(s.id)?.miles != null || s.run_miles_manual != null) ? A.round(runs.reduce((a, s) => a + (wh.get(s.id)?.miles ?? s.run_miles_manual ?? 0), 0), 1) : null,
      planned_miles: runs.reduce((a, s) => a + (slotOf(b, s.slot).miles?.[i] ?? 0), 0) }; });
  return c.json({ unit, block: { id: b.id, name: b.name, start_date: b.start_date, end_date: endDate(b) }, lifts, weeks });
});

// ---------------- routes: weekly check-in (read by the coach through MCP get_training) ----------------
/** Everything the weekly check-in needs about training: last week and this week session by session, lift progression,
 *  runs vs the heart-rate cap, recent exercise changes, and the next 3 weeks against holidays/trips/busy days. Read only. */
training.get("/checkin", async c => {
  const db = c.env.DB, q = c.req.query("date"), t = q && isIsoDate(q) ? q : today(c.env), unit = await unitOf(c), ahead = A.addDays(t, 21);
  const [b, evs, saved] = await Promise.all([currentBlock(db, t), events(db, A.addDays(t, -7), ahead),
    db.prepare(`SELECT kind, title, start_date, COALESCE(end_date, start_date) end_date FROM context_item WHERE source_id = 'hybrid_ai' AND start_date IS NOT NULL
      AND start_date <= ? AND COALESCE(end_date, start_date) >= ? ORDER BY start_date`).bind(ahead, t).all<any>()]);
  const eventsOut = { owner_events: evs.map(e => ({ kind: e.kind, title: e.title, start_date: e.start_date, end_date: e.end_date })),
    coach_saved_context: saved.results, note: "Only owner events flag sessions in the Train page. Coach-saved context is a reminder; suggest the owner add it under Train → Block → Plan around." };
  if (!b) return c.json({ date: t, unit, block: null, note: "No training block yet. The owner starts one in HYBRID → Train.", events: eventsOut });
  const total = totalWeeks(b), pos = T.blockPos(b.start_date, total, t), cond = await conditioning(db, b.id);
  const week = pos?.week ?? (t < b.start_date ? 0 : total + 1), deloadStart = A.addDays(b.start_date, b.weeks * 7);
  const all = (await sessionsOf(db, b.id)).filter(s => visible(s, cond));
  const reviewWeeks = [week - 1, week].filter(w => w >= 1 && w <= total);
  const inReview = all.filter(s => reviewWeeks.includes(s.week));
  const [wh, sets, chg] = await Promise.all([
    whoopFor(db, inReview.map(s => ({ id: s.id, scheduled_date: s.scheduled_date, kind: slotOf(b, s.slot).kind }))),
    inReview.length ? db.prepare(`SELECT session_id, exercise_key, kind, weight_kg, reps, rpe FROM training_set WHERE session_id IN (${inReview.map(() => "?").join(",")})
      AND (weight_kg IS NOT NULL OR reps IS NOT NULL)`).bind(...inReview.map(s => s.id)).all<any>() : Promise.resolve({ results: [] as any[] }),
    db.prepare("SELECT slot, scope, from_week, op, data_json, exercise_key, created_at FROM training_exercise_change WHERE block_id = ? AND reverted_at IS NULL AND created_at >= ? ORDER BY created_at")
      .bind(b.id, A.addDays(t, -14)).all<any>()]);
  const detail = (s: Session) => {
    const sl = slotOf(b, s.slot), dl = isDeload(b, s.week), x = wh.get(s.id), mine = sets.results.filter(r => r.session_id === s.id);
    const top = mine.find(r => r.exercise_key === "main" && r.kind === "top"), target = dl ? b.program.deload.rpe : b.program.weeks[s.week - 1]!.rpe;
    return { title: sl.title, kind: sl.kind, optional: !!sl.optional, planned_date: s.planned_date, scheduled_date: s.scheduled_date, moved: s.scheduled_date !== s.planned_date,
      status: s.status, past: s.scheduled_date < t, short_version: !!s.short_version, low_recovery: !!s.low_recovery,
      main: sl.main ? { name: b.program.main[sl.main].name, skipped: !!s.main_skipped, deload: dl,
        top_set: top ? { value: T.show(top.weight_kg, unit), reps: top.reps, rpe: top.rpe, target_rpe: target, rpe_vs_target: top.rpe != null ? A.round(top.rpe - target, 1) : null } : null } : null,
      sets_logged: mine.length,
      run: sl.kind === "run" ? { planned_miles: sl.miles?.[s.week - 1] ?? null, miles: x?.miles ?? s.run_miles_manual ?? null, miles_source: x?.miles != null ? "whoop" : s.run_miles_manual != null ? "manual" : null,
        avg_hr: x?.avg_hr ?? null, over_zone2_cap_pct: x?.zones?.over_cap_pct ?? null } : null,
      whoop_strain: x?.strain ?? null };
  };
  const weekOut = (w: number) => { const ws = inReview.filter(s => s.week === w), req = ws.filter(s => !slotOf(b, s.slot).optional), due = req.filter(s => s.scheduled_date < t || s.status !== "planned");
    return { week: w, deload: isDeload(b, w), conditioning: cond.get(w) ?? "own", start: T.blockDate(b.start_date, w, 0),
      required: req.length, done: req.filter(s => s.status === "done").length, skipped: req.filter(s => s.status === "skipped").length,
      missed_unlogged: due.filter(s => s.status === "planned").length, sessions: ws.map(detail) }; };
  const upcoming = all.filter(s => s.scheduled_date > t && s.scheduled_date <= ahead && s.status === "planned");
  const nameOf = (r: any) => (r.data_json ? JSON.parse(r.data_json).name : null);
  return c.json({ date: t, unit,
    block: { name: b.name, start_date: b.start_date, end_date: endDate(b), week, total_weeks: total, deload_week_start: deloadStart,
      phase: week === 0 ? "not_started" : week > total ? "finished" : isDeload(b, week) ? "deload" : `training_week_${week}`,
      block_review_due: t >= A.addDays(deloadStart, -2), next_week_rpe: week + 1 <= b.weeks ? b.program.weeks[week]!.rpe : null },
    weeks: reviewWeeks.map(weekOut),
    lifts: await liftProgress(db, b, unit, t),
    exercise_changes_last_14_days: chg.results.map(r => ({ day: slotOf(b, r.slot)?.title ?? r.slot, op: r.op, scope: r.scope === "block" ? "this and later weeks" : "one session",
      from_week: r.from_week, name: nameOf(r), key: r.exercise_key, created_at: r.created_at })),
    next_3_weeks: { sessions: upcoming.map(s => ({ title: slotOf(b, s.slot).title, date: s.scheduled_date, week: s.week, optional: !!slotOf(b, s.slot).optional })),
      collisions: T.collisions(upcoming.filter(s => !slotOf(b, s.slot).optional), evs).map(x => ({ title: slotOf(b, x.session.slot).title, date: x.session.scheduled_date, events: x.events })),
      f45_weeks: Array.from(cond).filter(([, v]) => v === "f45").map(([w]) => w).sort() },
    events: eventsOut,
    how_to_change: "Owner moves sessions by dragging them in HYBRID → Train, toggles F45 per week there, and adds holidays/trips under Train → Block → Plan around. The coach suggests; it cannot move sessions." });
});

/** Sessions scheduled on `date` (visible only), for phone reminders. */
export const sessionsOn = (db: D1Database, date: string) => sessionsBetween(db, date, date);
export async function sessionsBetween(db: D1Database, from: string, to: string) {
  const rows = (await db.prepare(`SELECT s.*, COALESCE(w.conditioning, 'own') cond FROM training_session s JOIN training_block b ON b.id = s.block_id
      LEFT JOIN training_week w ON w.block_id = s.block_id AND w.week = s.week WHERE b.status != 'cancelled' AND s.scheduled_date BETWEEN ? AND ? ORDER BY s.scheduled_date, s.slot`).bind(from, to).all<any>()).results;
  const blocks = new Map<string, Block | null>(), out = [];
  for (const s of rows) {
    if (s.f45_only && s.cond !== "f45") continue;
    if (!blocks.has(s.block_id)) blocks.set(s.block_id, await getBlock(db, s.block_id));
    const b = blocks.get(s.block_id); if (!b) continue;
    const sl = slotOf(b, s.slot), dl = isDeload(b, s.week), m = sl.main ? b.program.main[sl.main] : null;
    out.push({ id: s.id as string, date: s.scheduled_date as string, title: sl.title, kind: sl.kind, optional: !!sl.optional, status: s.status as string, deload: dl,
      main: m ? { name: m.name, reps: dl ? m.dl[1] : m.top[s.week - 1]!, rpe: dl ? b.program.deload.rpe : b.program.weeks[s.week - 1]!.rpe } : null,
      prim: sl.prim?.name ?? null, miles: sl.miles?.[s.week - 1] ?? null });
  }
  return out;
}
