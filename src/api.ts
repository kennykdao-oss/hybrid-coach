import { Hono } from "hono";
import { z } from "zod";
import * as A from "./analytics";
import { isIsoDate } from "./analytics/dates";
import { kgToLb, lbToKg } from "./units";
import { nowIso, ulid } from "./util";

export type Env = { DB: D1Database; TZ_DEFAULT?: string };
const PRIORITY: Record<string, number> = { manual: 100, apple_health: 60, workbook: 40, cronometer_csv: 30 };
const NUT_NUMERIC = ["kcal", "protein_g", "carbs_g", "fat_g", "fiber_g", "water_ml", "sat_fat_g", "sodium_mg", "alcohol_g"];

export const api = new Hono<{ Bindings: Env }>();

const bad = (c: any, msg: string, status = 400) => c.json({ error: msg }, status);
const today = (env: Env) => A.localDate(new Date(), env.TZ_DEFAULT ?? "America/New_York");
const rng = (c: any, maxDays = 400) => {
  const to = c.req.query("to") ?? today(c.env), from = c.req.query("from") ?? A.addDays(to, -89);
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) return null;
  if (A.diffDays(from, to) > maxDays) return null;
  return { from, to };
};

// ---------------- data loaders ----------------
export async function effectiveWeights(db: D1Database, from: string, to: string) {
  const rows = (await db.prepare("SELECT local_date, kg, source_id FROM weight_measurement WHERE status='ok' AND local_date BETWEEN ? AND ?")
    .bind(from, to).all<any>()).results;
  const best = new Map<string, any>();
  for (const r of rows) { const b = best.get(r.local_date); if (!b || (PRIORITY[r.source_id] ?? 0) > (PRIORITY[b.source_id] ?? 0)) best.set(r.local_date, r); }
  return [...best.values()].sort((a, b) => a.local_date.localeCompare(b.local_date)).map(r => ({ date: r.local_date as string, kg: r.kg as number, source: r.source_id as string }));
}
export async function loadTargetVersions(db: D1Database): Promise<A.TargetVersion[]> {
  const rows = (await db.prepare(`SELECT v.id, v.effective_from, v.effective_to, d.day_type, d.protein_g, d.carbs_g, d.fat_g, d.fiber_g, d.water_ml
    FROM target_version v JOIN target_daytype d ON d.target_version_id = v.id ORDER BY v.effective_from`).all<any>()).results;
  const m = new Map<string, A.TargetVersion>();
  for (const r of rows) {
    const v: A.TargetVersion = m.get(r.id) ?? { id: r.id, effective_from: r.effective_from, effective_to: r.effective_to, byType: {} };
    v.byType[r.day_type as "all"] = { protein_g: r.protein_g, carbs_g: r.carbs_g, fat_g: r.fat_g, fiber_g: r.fiber_g, water_ml: r.water_ml };
    m.set(r.id, v);
  }
  return [...m.values()];
}
async function planOn(db: D1Database, date: string): Promise<A.PlanDay[]> {
  return (await db.prepare(`SELECT weekday, day_type FROM training_plan WHERE effective_from = (SELECT MAX(effective_from) FROM training_plan WHERE effective_from <= ?)`)
    .bind(date).all<A.PlanDay>()).results;
}
async function goalKg(db: D1Database) {
  const g = await db.prepare("SELECT target_value, unit FROM goal WHERE id='goal_goal_weight'").first<any>();
  return g ? (g.unit === "lb" ? lbToKg(g.target_value) : g.target_value) : null;
}
async function currentPhase(db: D1Database, date: string) {
  return (await db.prepare("SELECT kind, label, start_date FROM nutrition_phase WHERE start_date <= ? AND (end_date IS NULL OR end_date >= ?) ORDER BY start_date DESC LIMIT 1")
    .bind(date, date).first<any>()) ?? null;
}

// ---------------- weight ----------------
const WeightIn = z.object({ value: z.number().positive(), unit: z.enum(["lb", "kg"]).default("lb"), local_date: z.string().refine(isIsoDate).optional(),
  fasted: z.boolean().default(true), note: z.string().max(200).optional() });

api.post("/weight", async c => {
  const p = WeightIn.safeParse(await c.req.json().catch(() => null)); if (!p.success) return bad(c, "Send {value, unit?: 'lb'|'kg', local_date?: 'YYYY-MM-DD'}.");
  const kg = p.data.unit === "lb" ? lbToKg(p.data.value) : p.data.value;
  if (kg < 30 || kg > 250) return bad(c, "Weight must be between 66 and 550 lb.");
  const date = p.data.local_date ?? today(c.env), db = c.env.DB, now = nowIso();
  if (date > today(c.env)) return bad(c, "Date can't be in the future.");
  const ex = await db.prepare("SELECT id, kg FROM weight_measurement WHERE local_date=? AND source_id='manual'").bind(date).first<any>();
  if (ex) {
    await db.batch([
      db.prepare("UPDATE weight_measurement SET kg=?, status='ok', updated_at=? WHERE id=?").bind(kg, now, ex.id),
      db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(ulid(), "weight_measurement", ex.id, "kg", String(ex.kg), String(kg), p.data.note ?? "manual correction", "owner", now)]);
    return c.json({ status: "corrected", local_date: date, lb: A.round(kgToLb(kg)), previous_lb: A.round(kgToLb(ex.kg)) });
  }
  await db.prepare(`INSERT INTO weight_measurement (id, local_date, measured_at, kg, fasted, source_id, status, created_at, updated_at) VALUES (?,?,?,?,?,'manual','ok',?,?)`)
    .bind(ulid(), date, now, kg, p.data.fasted ? 1 : 0, now, now).run();
  return c.json({ status: "saved", local_date: date, lb: A.round(kgToLb(kg)) }, 201);
});

api.get("/weight", async c => {
  const r = rng(c, 4000); if (!r) return bad(c, "Use ?from=YYYY-MM-DD&to=YYYY-MM-DD (from ≤ to).");
  const w = await effectiveWeights(c.env.DB, A.addDays(r.from, -6), r.to);
  const roll = A.rollingAverage(w, r.from, r.to);
  const byDate = new Map(w.map(x => [x.date, x]));
  return c.json({ unit: "lb", days: roll.map(d => ({ date: d.date, lb: byDate.has(d.date) ? A.round(kgToLb(byDate.get(d.date)!.kg)) : null,
    source: byDate.get(d.date)?.source ?? null, avg7_lb: d.avg == null ? null : A.round(kgToLb(d.avg)), n7: d.n })) });
});

// ---------------- daily summary (targets, day types, adherence, coverage) ----------------
api.get("/summary", async c => {
  const r = rng(c); if (!r) return bad(c, "Use ?from&to, at most 400 days.");
  const db = c.env.DB, dates = A.dateRange(r.from, r.to);
  const [versions, plan, nut, overrides] = await Promise.all([
    loadTargetVersions(db), planOn(db, r.to),
    db.prepare("SELECT * FROM nutrition_day WHERE local_date BETWEEN ? AND ?").bind(r.from, r.to).all<any>(),
    db.prepare("SELECT local_date, day_type FROM day_override WHERE local_date BETWEEN ? AND ?").bind(r.from, r.to).all<any>()]);
  const nutMap = new Map(nut.results.map((n: any) => [n.local_date, n]));
  const ov = new Map(overrides.results.map((o: any) => [o.local_date, o.day_type]));
  const days = dates.map(date => {
    const dayType = A.dayTypeFor(date, plan, ov.get(date));
    const t = A.targetFor(versions, date, dayType), n = nutMap.get(date);
    const counted = n && A.COUNTED.has(n.completeness);
    return { date, day_type: dayType, target: t, intake: n ? Object.fromEntries(["completeness", "primary_source_id", ...NUT_NUMERIC].map(k => [k, n[k]])) : null,
      scores: counted && t?.kcal && n.kcal != null ? { kcal: A.kcalScore(n.kcal, t.kcal), protein: t.protein_g && n.protein_g != null ? A.proteinScore(n.protein_g, t.protein_g) : null } : null };
  });
  const cov = A.coverage(dates, new Map(nut.results.map((n: any) => [n.local_date, { date: n.local_date, kcal: n.kcal, completeness: n.completeness }])));
  const bias = A.weekendBias(dates, new Map(nut.results.map((n: any) => [n.local_date, { date: n.local_date, kcal: n.kcal, completeness: n.completeness }])));
  const countedDays = days.filter(d => d.scores);
  const avg = (k: string) => { const v = days.filter(d => d.intake && A.COUNTED.has(d.intake.completeness) && d.intake[k] != null).map(d => d.intake![k] as number); return A.mean(v); };
  return c.json({ from: r.from, to: r.to, coverage: cov, weekend_bias: bias,
    averages_counted_days: Object.fromEntries(NUT_NUMERIC.map(k => [k, avg(k)])),
    adherence: { kcal: A.mean(countedDays.map(d => d.scores!.kcal)), protein: A.mean(countedDays.filter(d => d.scores!.protein != null).map(d => d.scores!.protein!)),
      definition: "Mean over counted days of each day's score against that day's target (see analytics/adherence.ts)." },
    days });
});

api.get("/forecast", async c => {
  const db = c.env.DB, t = today(c.env), g = await goalKg(db), ph = await currentPhase(db, t);
  if (g == null) return c.json({ status: "no_goal" });
  const w = await effectiveWeights(db, A.addDays(t, -30), t);
  const f = A.forecastGoal({ weights: w, today: t, goalKg: g, phase: ph?.kind ?? "unknown" });
  if (f.status !== "ok") return c.json(f);
  const d = (n: number | null) => (n == null ? null : A.addDays(t, Math.round(n)));
  return c.json({ status: "ok", trend_lb: A.round(kgToLb(f.trendKg)), rate_lb_per_week: A.round(kgToLb(f.ratePerWeekKg), 2),
    range_lb_per_week: [A.round(kgToLb(f.rateLoKg), 2), A.round(kgToLb(f.rateHiKg), 2)], weigh_ins: f.n,
    goal_date_likely: d(f.daysMid), goal_date_range: [d(f.daysFast), d(f.daysSlow)],
    note: "Informational only. Assumes the current pace continues; never used to set targets." });
});

api.get("/maintenance", async c => {
  const r = rng(c, 120); if (!r) return bad(c, "Use ?from&to, at most 120 days.");
  const db = c.env.DB, dates = A.dateRange(r.from, r.to);
  const [nut, w, prof] = await Promise.all([db.prepare("SELECT local_date, kcal, completeness FROM nutrition_day WHERE local_date BETWEEN ? AND ?").bind(r.from, r.to).all<any>(),
    effectiveWeights(db, A.addDays(r.from, -6), r.to), db.prepare("SELECT * FROM user_profile WHERE id='owner'").first<any>()]);
  const m = new Map(nut.results.map((n: any) => [n.local_date, { date: n.local_date, kcal: n.kcal, completeness: n.completeness }]));
  const cov = A.coverage(dates, m), bias = A.weekendBias(dates, m);
  const roll = A.rollingAverage(w, r.from, r.to).filter(x => x.avg != null);
  if (!prof?.height_cm || !prof?.birth_date || roll.length < 2) return c.json({ status: "insufficient_data", reason: "Needs profile (height, birth date) and weigh-ins at both ends of the window." });
  const age = A.diffDays(prof.birth_date, r.to) / 365.25;
  const bmr = A.bmrMifflin(roll[roll.length - 1]!.avg!, prof.height_cm, age, prof.sex ?? "male");
  const est = A.estimateMaintenance({ intakeKcal: nut.results.filter((n: any) => A.COUNTED.has(n.completeness) && n.kcal != null).map((n: any) => n.kcal),
    days: dates.length, trendStartKg: roll[0]!.avg!, trendEndKg: roll[roll.length - 1]!.avg!, coveragePct: cov.counted / cov.days, weekendBiased: bias.biased, bmrKcal: bmr });
  return c.json({ window: r, coverage: { counted: cov.counted, days: cov.days, weekend_missing_rate: bias.weekendMissingRate }, bmr_kcal: Math.round(bmr), ...est });
});

// ---------------- goal, targets, plan ----------------
api.get("/goal", async c => c.json({ goal_weight_lb: await goalKg(c.env.DB).then(k => (k == null ? null : A.round(kgToLb(k)))) }));
api.put("/goal", async c => {
  const p = z.object({ goal_weight_lb: z.number().min(90).max(400) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {goal_weight_lb: number}.");
  const now = nowIso();
  await c.env.DB.prepare(`INSERT INTO goal (id, kind, target_value, unit, created_at, updated_at) VALUES ('goal_goal_weight','goal_weight',?,'lb',?,?)
    ON CONFLICT (id) DO UPDATE SET target_value=excluded.target_value, unit='lb', updated_at=excluded.updated_at`).bind(p.data.goal_weight_lb, now, now).run();
  return c.json({ goal_weight_lb: p.data.goal_weight_lb });
});

api.get("/targets", async c => {
  const v = await loadTargetVersions(c.env.DB), t = today(c.env);
  return c.json({ current: A.versionOn(v, t), history: v.slice().reverse() });
});
const MacroIn = z.object({ protein_g: z.number().min(0).max(400), carbs_g: z.number().min(0).max(900), fat_g: z.number().min(0).max(300),
  fiber_g: z.number().min(0).max(100).optional(), water_ml: z.number().min(0).max(8000).optional() });
// Manual target versions (owner only). AI-originated changes will go through proposals + passkey approval (Phase 5).
api.post("/targets", async c => {
  const p = z.object({ effective_from: z.string().refine(isIsoDate), training: MacroIn, rest: MacroIn, note: z.string().max(300).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {effective_from, training:{protein_g,carbs_g,fat_g,fiber_g?,water_ml?}, rest:{...}}.");
  const db = c.env.DB, now = nowIso(), id = ulid(), d = p.data;
  if (d.effective_from < today(c.env)) return bad(c, "New targets can't start in the past; past adherence stays tied to the targets that applied then.");
  await db.batch([
    db.prepare("UPDATE target_version SET effective_to=? WHERE effective_to IS NULL AND effective_from < ?").bind(d.effective_from, d.effective_from),
    db.prepare("INSERT INTO target_version (id, effective_from, origin, note, created_at, updated_at) VALUES (?,?, 'manual', ?, ?, ?)").bind(id, d.effective_from, d.note ?? null, now, now),
    ...(["training", "rest"] as const).map(k => db.prepare("INSERT INTO target_daytype (target_version_id, day_type, protein_g, carbs_g, fat_g, fiber_g, water_ml) VALUES (?,?,?,?,?,?,?)")
      .bind(id, k, d[k].protein_g, d[k].carbs_g, d[k].fat_g, d[k].fiber_g ?? null, d[k].water_ml ?? null))]);
  return c.json({ id, effective_from: d.effective_from }, 201);
});

// ---------------- nutrition phase (owner-set; the coach can't change it) ----------------
const PHASES = ["cut", "maintenance", "build", "calibration", "travel"] as const;
api.get("/phase", async c => {
  const t = today(c.env), db = c.env.DB;
  const [cur, hist] = await Promise.all([currentPhase(db, t),
    db.prepare("SELECT kind, label, objective, start_date, end_date, provenance FROM nutrition_phase ORDER BY start_date DESC LIMIT 8").all()]);
  return c.json({ current: cur, history: hist.results, options: PHASES });
});
api.put("/phase", async c => {
  const t = today(c.env);
  const p = z.object({ kind: z.enum(PHASES), start_date: z.string().refine(isIsoDate).optional(), label: z.string().max(60).optional(), objective: z.string().max(300).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, `Send {kind: ${PHASES.join("|")}, start_date?}.`);
  const start = p.data.start_date ?? t;
  if (start < A.addDays(t, -30) || start > A.addDays(t, 60)) return bad(c, "Start date must be within the last 30 days or the next 60.");
  const db = c.env.DB, now = nowIso(), id = ulid();
  const open = await db.prepare("SELECT id, kind, start_date FROM nutrition_phase WHERE (end_date IS NULL OR end_date >= ?) AND start_date <= ? ORDER BY start_date DESC").bind(start, start).all<any>();
  await db.batch([
    // End whatever was running the day before; drop any not-yet-started phase this replaces.
    db.prepare("UPDATE nutrition_phase SET end_date = ?, updated_at = ? WHERE start_date < ? AND (end_date IS NULL OR end_date >= ?)").bind(A.addDays(start, -1), now, start, start),
    db.prepare("DELETE FROM nutrition_phase WHERE start_date >= ? AND provenance = 'owner_confirmed'").bind(start),
    db.prepare("INSERT INTO nutrition_phase (id, kind, start_date, end_date, label, objective, provenance, created_at, updated_at) VALUES (?,?,?,NULL,?,?, 'owner_confirmed', ?, ?)")
      .bind(id, p.data.kind, start, p.data.label ?? null, p.data.objective ?? null, now, now),
    db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(ulid(), "nutrition_phase", id, "kind", open.results[0]?.kind ?? null, p.data.kind, `owner set phase from ${start}`, "owner", now),
  ]);
  return c.json({ ok: true, id, kind: p.data.kind, start_date: start });
});
// Preview a manual target set: kcal and the same safety check the coach must pass (shown as advice; the owner decides).
api.post("/targets/check", async c => {
  const p = z.object({ training: MacroIn, rest: MacroIn }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {training:{protein_g,carbs_g,fat_g}, rest:{...}}.");
  const { safetyFor } = await import("./proposals");
  const s = await safetyFor(c.env as any, p.data.training, p.data.rest);
  return c.json({ kcal: { training: s.computed.kcal_training, rest: s.computed.kcal_rest }, ok: s.ok, failures: s.failures, warnings: s.warnings, computed: s.computed });
});

api.get("/training-plan", async c => c.json({ days: await planOn(c.env.DB, c.req.query("date") ?? today(c.env)) }));
api.put("/training-plan", async c => {
  const p = z.object({ effective_from: z.string().refine(isIsoDate), days: z.array(z.object({ weekday: z.number().int().min(0).max(6), planned: z.string().max(80),
    day_type: z.enum(["training", "rest"]), optional: z.boolean().default(false) })).length(7) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success || new Set(p.data.days.map(d => d.weekday)).size !== 7) return bad(c, "Send 7 days (weekday 0–6) with planned and day_type.");
  const db = c.env.DB;
  await db.batch(p.data.days.map(d => db.prepare(`INSERT INTO training_plan (effective_from, weekday, planned, day_type, optional) VALUES (?,?,?,?,?)
    ON CONFLICT (effective_from, weekday) DO UPDATE SET planned=excluded.planned, day_type=excluded.day_type, optional=excluded.optional`)
    .bind(p.data.effective_from, d.weekday, d.planned, d.day_type, d.optional ? 1 : 0)));
  return c.json({ ok: true });
});
api.put("/day-override/:date", async c => {
  const date = c.req.param("date"), p = z.object({ day_type: z.enum(["training", "rest"]), reason: z.string().max(200).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!isIsoDate(date) || !p.success) return bad(c, "Send {day_type: 'training'|'rest'}.");
  await c.env.DB.prepare(`INSERT INTO day_override (local_date, day_type, reason, created_at) VALUES (?,?,?,?) ON CONFLICT (local_date) DO UPDATE SET day_type=excluded.day_type, reason=excluded.reason`)
    .bind(date, p.data.day_type, p.data.reason ?? null, nowIso()).run();
  return c.json({ ok: true });
});

// ---------------- import review ----------------
api.get("/issues", async c => {
  const st = c.req.query("status") ?? "open";
  const rows = (await c.env.DB.prepare("SELECT * FROM import_issue WHERE status = ? ORDER BY local_date LIMIT 500").bind(st).all()).results;
  return c.json({ issues: rows });
});
api.get("/import-jobs", async c => c.json({ jobs: (await c.env.DB.prepare("SELECT id, source_id, file_name, file_sha256, started_at, finished_at, status FROM import_job ORDER BY started_at DESC LIMIT 50").all()).results }));

// Close every open issue as reviewed without touching any data (flagged values stay excluded; conflicts keep the existing value).
api.post("/issues/dismiss-all", async c => {
  const db = c.env.DB, now = nowIso();
  const n = await db.prepare("SELECT COUNT(*) n FROM import_issue WHERE status = 'open'").first<number>("n");
  await db.batch([
    db.prepare("UPDATE import_issue SET status = 'dismissed', resolved_at = ? WHERE status = 'open'").bind(now),
    db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(ulid(), "import_issue", "*", "status", "open", "dismissed", `owner marked ${n ?? 0} items as reviewed; no data changed`, "owner", now),
  ]);
  return c.json({ ok: true, dismissed: n ?? 0 });
});

api.post("/issues/:id", async c => {
  const p = z.object({ action: z.enum(["accept", "keep", "exclude"]) }).safeParse(await c.req.json().catch(() => null));
  if (!p.success) return bad(c, "Send {action: 'accept'|'keep'|'exclude'}.");
  const db = c.env.DB, now = nowIso();
  const is = await db.prepare("SELECT * FROM import_issue WHERE id=?").bind(c.req.param("id")).first<any>();
  if (!is) return bad(c, "Issue not found.", 404);
  if (is.status !== "open") return bad(c, "Issue already resolved.", 409);
  const S: D1PreparedStatement[] = [];
  const corr = (table: string, key: string, field: string, o: unknown, n: unknown) => S.push(db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(ulid(), table, key, field, o == null ? null : String(o), n == null ? null : String(n), `import review: ${p.data.action} (${is.issue})`, "owner", now));
  const a = p.data.action;
  if (is.field === "weight") {
    const w = await db.prepare("SELECT * FROM weight_measurement WHERE local_date=? AND source_id=?").bind(is.local_date, is.source_id).first<any>();
    if (w) {
      if (a === "accept" && is.proposed_value && !isNaN(+is.proposed_value)) { const kg = lbToKg(+is.proposed_value); corr("weight_measurement", w.id, "kg", w.kg, kg); S.push(db.prepare("UPDATE weight_measurement SET kg=?, status='ok', updated_at=? WHERE id=?").bind(kg, now, w.id)); }
      else { const st = a === "exclude" ? "excluded" : "ok"; corr("weight_measurement", w.id, "status", w.status, st); S.push(db.prepare("UPDATE weight_measurement SET status=?, updated_at=? WHERE id=?").bind(st, now, w.id)); }
    }
  } else if (is.local_date) {
    const n = await db.prepare("SELECT * FROM nutrition_day WHERE local_date=?").bind(is.local_date).first<any>();
    if (n) {
      let set: Record<string, unknown> = {};
      if (is.issue === "conflict") {
        if (a === "accept" && is.proposed_value) { const pv = JSON.parse(is.proposed_value); set = { ...Object.fromEntries(NUT_NUMERIC.map(k => [k, pv[k] ?? null])), completeness: pv.completeness, primary_source_id: pv.source }; }
        if (a === "exclude") set = { completeness: "partial" };
      } else if (is.issue === "partial_day") {
        set = { completeness: a === "keep" ? "complete" : "partial" };
      } else if (NUT_NUMERIC.includes(is.field)) {
        if (a === "accept" && is.proposed_value != null && !isNaN(+is.proposed_value)) set = { [is.field]: +is.proposed_value, completeness: "corrected" };
        else if (a === "keep") set = { completeness: n.completeness === "needs_review" ? "complete" : n.completeness };
        else set = { completeness: "partial" };
      }
      for (const [k, v] of Object.entries(set)) if (n[k] !== v) corr("nutrition_day", is.local_date, k, n[k], v);
      if (Object.keys(set).length) S.push(db.prepare(`UPDATE nutrition_day SET ${Object.keys(set).map(k => k + "=?").join(",")}, updated_at=? WHERE local_date=?`).bind(...Object.values(set), now, is.local_date));
    }
  }
  S.push(db.prepare("UPDATE import_issue SET status=?, resolved_at=? WHERE id=?").bind(a === "accept" ? "accepted" : a === "keep" ? "kept" : "excluded", now, is.id));
  await db.batch(S);
  return c.json({ ok: true, status: a });
});

// ---------------- export ----------------
const EXPORT_TABLES = ["user_profile", "preference", "goal", "nutrition_phase", "target_version", "target_daytype", "training_plan", "data_source", "import_job",
  "import_issue", "weight_measurement", "nutrition_day", "daily_metric", "day_override", "correction", "coaching_note", "context_item", "sync_run", "raw_record"];
api.get("/export", async c => {
  const out: Record<string, unknown[]> = {};
  for (const t of EXPORT_TABLES) out[t] = (await c.env.DB.prepare(`SELECT * FROM ${t}`).all()).results;
  c.header("Content-Disposition", `attachment; filename="hybrid-export-${today(c.env)}.json"`);
  return c.json({ exported_at: nowIso(), schema_version: 1, tables: out });
});

// ---------------- home (Today screen) ----------------
const NON_TRAINING = new Set(["walking", "sauna", "massage-therapy", "percussive-massage", "meditation", "stretching", "ice-bath", "breathwork"]);
// Everything the Today screen shows, computed here so the browser and the AI never do arithmetic.
api.get("/home", async c => {
  const db = c.env.DB, t = today(c.env);
  const wk = A.lastCompleteWeek(t), prev = { start: A.addDays(wk.start, -7), end: A.addDays(wk.end, -7) };
  const from = A.addDays(t, -40);
  const [w, versions, plan, nut, metrics, phase, gKg, prof, openIssues, overrides] = await Promise.all([
    effectiveWeights(db, from, t), loadTargetVersions(db), planOn(db, t),
    db.prepare("SELECT * FROM nutrition_day WHERE local_date BETWEEN ? AND ?").bind(prev.start, t).all<any>(),
    db.prepare("SELECT local_date, metric, value FROM daily_metric WHERE local_date BETWEEN ? AND ?").bind(A.addDays(t, -13), t).all<any>(),
    currentPhase(db, t), goalKg(db), db.prepare("SELECT reference_weight_kg, reference_weight_date FROM user_profile WHERE id='owner'").first<any>(),
    db.prepare("SELECT COUNT(*) n FROM import_issue WHERE status='open'").first<number>("n"),
    db.prepare("SELECT local_date, day_type FROM day_override WHERE local_date BETWEEN ? AND ?").bind(prev.start, t).all<any>(),
  ]);
  const roll = A.rollingAverage(w, A.addDays(t, -27), t);
  const byDate = new Map(w.map(x => [x.date, x]));
  const nutMap = new Map(nut.results.map((n: any) => [n.local_date, n]));
  const ov = new Map(overrides.results.map((o: any) => [o.local_date, o.day_type]));
  const metric = (d: string, m: string) => metrics.results.find((x: any) => x.local_date === d && x.metric === m)?.value ?? null;
  const lb = (kg: number | null | undefined) => (kg == null ? null : A.round(kgToLb(kg)));

  const week = (r: { start: string; end: string }) => {
    const dates = A.dateRange(r.start, r.end);
    const cov = A.coverage(dates, new Map(nut.results.map((n: any) => [n.local_date, { date: n.local_date, kcal: n.kcal, completeness: n.completeness }])));
    const counted = dates.map(d => nutMap.get(d)).filter((n: any) => n && A.COUNTED.has(n.completeness)) as any[];
    const scored = counted.map(n => { const dt = A.dayTypeFor(n.local_date, plan, ov.get(n.local_date)); const tg = A.targetFor(versions, n.local_date, dt);
      return { n, tg, k: tg?.kcal && n.kcal != null ? A.kcalScore(n.kcal, tg.kcal) : null, pHit: tg?.protein_g && n.protein_g != null ? n.protein_g >= tg.protein_g : null }; });
    const wAvg = A.mean(w.filter(x => x.date >= r.start && x.date <= r.end).map(x => x.kg));
    const avg = (k: string) => A.mean(counted.map(n => n[k]).filter((v: any) => v != null));
    const tgtKcal = A.mean(scored.map(s => s.tg?.kcal).filter((v): v is number => v != null));
    return { start: r.start, end: r.end, weight_avg_lb: lb(wAvg), weigh_ins: w.filter(x => x.date >= r.start && x.date <= r.end).length,
      coverage: cov, kcal_avg: avg("kcal"), kcal_target_avg: tgtKcal, protein_avg: avg("protein_g"), fiber_avg: avg("fiber_g"), water_ml_avg: avg("water_ml"),
      adherence_kcal: A.mean(scored.map(s => s.k).filter((v): v is number => v != null)),
      protein_days_hit: scored.filter(s => s.pHit === true).length, protein_days_scored: scored.filter(s => s.pHit != null).length };
  };
  const thisWeek = week(wk), lastWeek = week(prev);

  const logbook = A.dateRange(A.addDays(t, -6), t).reverse().map(d => {
    const n = nutMap.get(d), dt = A.dayTypeFor(d, plan, ov.get(d)), tg = A.targetFor(versions, d, dt);
    const prevW = [...w].reverse().find(x => x.date < d);
    const wd = byDate.get(d);
    return { date: d, day_type: dt, planned: null as string | null, weight_lb: lb(wd?.kg), weight_delta_lb: wd && prevW && A.diffDays(prevW.date, d) <= 3 ? A.round(kgToLb(wd.kg - prevW.kg)) : null,
      kcal: n?.kcal ?? null, completeness: n?.completeness ?? null, target_kcal: tg?.kcal ?? null, protein_g: n?.protein_g ?? null,
      steps: metric(d, "steps"), sleep_hours: metric(d, "sleep_hours") };
  });

  // ---- WHOOP: recovery is attached to its cycle's local date; main sleep to the day you woke ----
  const wFrom = A.addDays(t, -97);
  const [rec, slp, cyc, wo] = await Promise.all([
    // Recovery is scored when you wake: date it by its sleep's wake-up date (fall back to the cycle's day).
    db.prepare(`SELECT COALESCE(s.local_date, c.local_date) d, r.recovery_score v, r.hrv_ms hrv, r.rhr rhr FROM whoop_recovery r
      LEFT JOIN whoop_sleep s ON s.id = r.sleep_id LEFT JOIN whoop_cycle c ON c.id = r.cycle_id
      WHERE r.score_state = 'SCORED' AND COALESCE(s.local_date, c.local_date) BETWEEN ? AND ? ORDER BY d`).bind(wFrom, t).all<any>(),
    db.prepare("SELECT local_date d, asleep_ms, need_ms, performance_pct FROM whoop_sleep WHERE nap = 0 AND score_state = 'SCORED' AND local_date BETWEEN ? AND ?").bind(wFrom, t).all<any>(),
    db.prepare("SELECT local_date d, strain, step_count FROM whoop_cycle WHERE score_state = 'SCORED' AND local_date BETWEEN ? AND ?").bind(A.addDays(t, -13), t).all<any>(),
    db.prepare("SELECT local_date d, sport_name, strain FROM whoop_workout WHERE local_date BETWEEN ? AND ? ORDER BY start_at").bind(A.addDays(t, -6), t).all<any>(),
  ]);
  const last7 = A.addDays(t, -6), base0 = A.addDays(t, -97), base1 = A.addDays(t, -7);
  const avg = (rows: any[], k: string, a: string, b: string) => A.mean(rows.filter(r => r.d >= a && r.d <= b && r[k] != null).map(r => r[k]));
  const sleepH = (r: any) => (r.asleep_ms == null ? null : r.asleep_ms / 3_600_000);
  const slpH = slp.results.map(r => ({ d: r.d, h: sleepH(r), need: r.need_ms == null ? null : r.need_ms / 3_600_000 }));
  const latestRec = rec.results.length ? rec.results[rec.results.length - 1] : null;
  const recovery = rec.results.length || slp.results.length ? {
    latest: latestRec ? { date: latestRec.d, score: latestRec.v, hrv_ms: latestRec.hrv, rhr: latestRec.rhr } : null,
    avg7: { score: avg(rec.results, "v", last7, t), hrv_ms: avg(rec.results, "hrv", last7, t), rhr: avg(rec.results, "rhr", last7, t), sleep_h: avg(slpH, "h", last7, t), need_h: avg(slpH, "need", last7, t) },
    baseline90: { score: avg(rec.results, "v", base0, base1), hrv_ms: avg(rec.results, "hrv", base0, base1), rhr: avg(rec.results, "rhr", base0, base1), sleep_h: avg(slpH, "h", base0, base1),
      days: rec.results.filter(r => r.d >= base0 && r.d <= base1).length },
    spark: A.dateRange(A.addDays(t, -13), t).map(d => rec.results.find(r => r.d === d)?.v ?? null),
  } : null;
  for (const row of logbook as any[]) {
    const r = rec.results.find(x => x.d === row.date), sl = slpH.find(x => x.d === row.date), cy = cyc.results.find(x => x.d === row.date);
    row.recovery = r?.v ?? null;
    if (sl?.h != null) row.sleep_hours = Math.round(sl.h * 10) / 10;
    row.strain = cy?.strain ?? null;
    if (cy?.step_count != null && row.steps == null) row.steps = cy.step_count;
    // Auto-detected walks and recovery modalities aren't training sessions: count walks, list the rest.
    const day = wo.results.filter(w => w.d === row.date);
    row.workouts = day.filter(w => !NON_TRAINING.has(w.sport_name)).map(w => ({ sport: w.sport_name, strain: w.strain }));
    row.walks = day.filter(w => w.sport_name === "walking").length;
  }

  let forecast: unknown = null;
  if (gKg != null) {
    const f = A.forecastGoal({ weights: w, today: t, goalKg: gKg, phase: phase?.kind ?? "unknown" });
    forecast = f.status === "ok" ? { status: "ok", likely: A.addDays(t, Math.round(f.daysMid)), range: [A.addDays(t, Math.round(f.daysFast)), f.daysSlow == null ? null : A.addDays(t, Math.round(f.daysSlow))],
      rate_lb_per_week: A.round(kgToLb(f.ratePerWeekKg), 2) } : { status: f.status, reason: f.reason };
  }
  const last = w[w.length - 1];
  const trend = roll[roll.length - 1]?.avg ?? null;
  return c.json({
    today: t, phase, goal_lb: lb(gKg), reference: prof ? { weight_lb: lb(prof.reference_weight_kg), date: prof.reference_weight_date } : null,
    weight: { latest_lb: lb(last?.kg), latest_date: last?.date ?? null, trend_lb: lb(trend), to_goal_lb: trend != null && gKg != null ? A.round(kgToLb(trend - gKg)) : null,
      spark: roll.map(r => lb(r.avg)) },
    this_week: thisWeek, last_week: lastWeek, logbook, forecast, recovery, open_issues: openIssues ?? 0,
  });
});

// ---------------- one day in detail (tap a day in the logbook) ----------------
const NUT_LABELS: [string, string, string][] = [["kcal", "Calories", "kcal"], ["protein_g", "Protein", "g"], ["carbs_g", "Carbs", "g"], ["fat_g", "Fat", "g"],
  ["fiber_g", "Fiber", "g"], ["water_ml", "Water", "mL"], ["sat_fat_g", "Saturated fat", "g"], ["sodium_mg", "Sodium", "mg"], ["alcohol_g", "Alcohol", "g"]];
api.get("/day/:date", async c => {
  const date = c.req.param("date"), t = today(c.env);
  if (!isIsoDate(date) || date > t) return bad(c, "Use a past or current date (YYYY-MM-DD).");
  const db = c.env.DB;
  const [n, versions, plan, ov, w, metrics, cyc, rec, sleeps, wos] = await Promise.all([
    db.prepare("SELECT * FROM nutrition_day WHERE local_date = ?").bind(date).first<any>(), loadTargetVersions(db), planOn(db, date),
    db.prepare("SELECT day_type FROM day_override WHERE local_date = ?").bind(date).first<any>(), effectiveWeights(db, A.addDays(date, -13), date),
    db.prepare("SELECT metric, value FROM daily_metric WHERE local_date = ?").bind(date).all<any>(),
    db.prepare("SELECT strain, kilojoule, avg_hr, max_hr, step_count FROM whoop_cycle WHERE local_date = ? AND score_state = 'SCORED' ORDER BY start_at DESC LIMIT 1").bind(date).first<any>(),
    db.prepare(`SELECT r.recovery_score, r.hrv_ms, r.rhr, r.spo2, r.skin_temp_c FROM whoop_recovery r LEFT JOIN whoop_sleep s ON s.id = r.sleep_id LEFT JOIN whoop_cycle c ON c.id = r.cycle_id
      WHERE r.score_state = 'SCORED' AND COALESCE(s.local_date, c.local_date) = ? LIMIT 1`).bind(date).first<any>(),
    db.prepare("SELECT nap, asleep_ms, need_ms, light_ms, sws_ms, rem_ms, awake_ms, performance_pct, efficiency_pct, respiratory_rate FROM whoop_sleep WHERE local_date = ? AND score_state = 'SCORED'").bind(date).all<any>(),
    db.prepare("SELECT sport_name, start_at, end_at, strain, avg_hr, max_hr, kilojoule, distance_m FROM whoop_workout WHERE local_date = ? ORDER BY start_at").bind(date).all<any>()]);
  const dayType = A.dayTypeFor(date, plan, ov?.day_type);
  const tg = A.targetFor(versions, date, dayType) as Record<string, number | null> | null;
  const round = (v: number | null | undefined, d = 0) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
  const nutrients = NUT_LABELS.filter(([k]) => n?.[k] != null || tg?.[k] != null).map(([k, label, unit]) => {
    const v = n?.[k] ?? null, target = tg?.[k] ?? null;
    return { key: k, label, unit, value: round(v, k === "kcal" || k.endsWith("_ml") || k.endsWith("_mg") ? 0 : 1), target: round(target), pct_of_target: v != null && target ? Math.round((v / target) * 100) : null };
  });
  const p = n?.protein_g, cb = n?.carbs_g, f = n?.fat_g;
  const macroKcal = p != null && cb != null && f != null ? 4 * p + 4 * cb + 9 * f : null;
  const split = macroKcal ? { protein_pct: Math.round((4 * p * 100) / macroKcal), carbs_pct: Math.round((4 * cb * 100) / macroKcal), fat_pct: Math.round((9 * f * 100) / macroKcal) } : null;
  const roll = A.rollingAverage(w, date, date)[0]?.avg ?? (w.length ? w[w.length - 1]!.kg : null);
  const weighIn = w.find(x => x.date === date);
  const h = (ms: number | null | undefined) => (ms == null ? null : Math.round(ms / 360_000) / 10);
  const main = sleeps.results.find(s => !s.nap), naps = sleeps.results.filter(s => s.nap);
  const metric = (m: string) => metrics.results.find(x => x.metric === m)?.value ?? null;
  const dates = { prev: A.addDays(date, -1), next: date < t ? A.addDays(date, 1) : null };
  return c.json({
    date, today: date === t, day_type: dayType, ...dates,
    nutrition: n ? { completeness: n.completeness, source: n.primary_source_id, nutrients, energy_split: split,
      protein_g_per_kg: p != null && roll ? round(p / roll, 1) : null } : { completeness: null, nutrients, energy_split: null, protein_g_per_kg: null },
    weight: { weigh_in_lb: weighIn ? A.round(kgToLb(weighIn.kg)) : null, avg7_lb: roll ? A.round(kgToLb(roll)) : null },
    activity: { steps: cyc?.step_count ?? metric("steps"), strain: round(cyc?.strain, 1), energy_kcal_est: cyc?.kilojoule != null ? Math.round(cyc.kilojoule / 4.184) : null,
      avg_hr: round(cyc?.avg_hr), max_hr: round(cyc?.max_hr),
      workouts: wos.results.map(x => ({ sport: x.sport_name, minutes: x.start_at && x.end_at ? Math.round((Date.parse(x.end_at) - Date.parse(x.start_at)) / 60000) : null,
        strain: round(x.strain, 1), avg_hr: round(x.avg_hr), max_hr: round(x.max_hr), kcal_est: x.kilojoule != null ? Math.round(x.kilojoule / 4.184) : null,
        distance_km: x.distance_m != null ? round(x.distance_m / 1000, 2) : null, training: !NON_TRAINING.has(x.sport_name) })) },
    recovery: rec ? { score: round(rec.recovery_score), hrv_ms: round(rec.hrv_ms), rhr: round(rec.rhr), spo2: round(rec.spo2, 1), skin_temp_c: round(rec.skin_temp_c, 1) } : null,
    sleep: main ? { asleep_h: h(main.asleep_ms), need_h: h(main.need_ms), performance_pct: round(main.performance_pct), efficiency_pct: round(main.efficiency_pct),
      stages_h: { light: h(main.light_ms), deep: h(main.sws_ms), rem: h(main.rem_ms), awake: h(main.awake_ms) }, naps: naps.length, nap_h: h(naps.reduce((a, s) => a + (s.asleep_ms ?? 0), 0) || null) }
      : (metric("sleep_hours") != null ? { asleep_h: metric("sleep_hours") } : null),
  });
});
