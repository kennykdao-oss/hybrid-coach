// GET /api/week: Monday to Sunday of the owner's current week, for the top of the Today screen (D-043).
import { Hono } from "hono";
import * as A from "./analytics";
import { kcalLine, pictureFor, pictureOf, PICTURES, type Picture, type When } from "./analytics/today";
import { effectiveWeights, loadTargetVersions, NON_TRAINING, planOn } from "./api";
import { dayTypeOverrides, family, sessionsBetween } from "./training";
import { kgToLb } from "./units";

export const weekApi = new Hono<{ Bindings: { DB: D1Database; TZ_DEFAULT?: string } }>();

const famPicture = (sport: string | null): Picture => { const f = family(sport); return f === "lift" || f === "run" ? f : "other"; };
const pretty = (s: string) => { const t = s.replace(/[-_]/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

weekApi.get("/", async c => {
  const db = c.env.DB, t = A.localDate(new Date(), c.env.TZ_DEFAULT ?? "America/New_York");
  const from = A.addDays(t, -((A.weekday(t) + 6) % 7)), to = A.addDays(from, 6);
  const rows = async (sql: string) => (await db.prepare(sql).bind(from, to).all<any>()).results;
  const [sessions, versions, plan, dayTypes, weights, food, workouts, recovery, sleep] = await Promise.all([
    sessionsBetween(db, from, to), loadTargetVersions(db), planOn(db, t), dayTypeOverrides(db, from, to), effectiveWeights(db, from, to),
    rows("SELECT local_date d, kcal, protein_g, completeness FROM nutrition_day WHERE local_date BETWEEN ? AND ?"),
    rows("SELECT local_date d, sport_name FROM whoop_workout WHERE local_date BETWEEN ? AND ? ORDER BY start_at"),
    // Same dating as /api/home: recovery belongs to the morning you woke up.
    rows(`SELECT COALESCE(s.local_date, c.local_date) d, r.recovery_score, r.hrv_ms, r.rhr FROM whoop_recovery r LEFT JOIN whoop_sleep s ON s.id = r.sleep_id LEFT JOIN whoop_cycle c ON c.id = r.cycle_id
      WHERE r.score_state = 'SCORED' AND COALESCE(s.local_date, c.local_date) BETWEEN ? AND ?`),
    rows("SELECT local_date d, asleep_ms FROM whoop_sleep WHERE nap = 0 AND score_state = 'SCORED' AND local_date BETWEEN ? AND ?"),
  ]);
  const days = A.dateRange(from, to).map(d => {
    const when: When = d < t ? "past" : d === t ? "today" : "future";
    const planned = sessions.filter(s => s.date === d), sports = workouts.filter(w => w.d === d && w.sport_name && !NON_TRAINING.has(w.sport_name)).map(w => w.sport_name as string);
    const recorded = sports.map(famPicture), picture = pictureFor(when, planned, recorded);
    // Titles in the same order as pictures. A recorded workout takes the name of the session it matches.
    const open = planned.filter(s => s.status !== "skipped"), names: { p: Picture; name: string }[] = [];
    const did = open.filter(s => s.status === "done" || recorded.includes(pictureOf(s.kind)));
    const useDid = when === "past" ? recorded.length > 0 || did.length > 0 : !open.length;
    for (const s of useDid ? did : open) names.push({ p: pictureOf(s.kind), name: s.title.replace(/ · /g, ", ") });
    if (useDid) for (const s of sports) if (!did.some(x => pictureOf(x.kind) === famPicture(s))) names.push({ p: famPicture(s), name: pretty(s) });
    const title = [...new Set(PICTURES.flatMap(p => names.filter(n => n.p === p).map(n => n.name)))].join(" and ") || "Rest day";
    const dt = A.dayTypeFor(d, plan, dayTypes.get(d)), tg = A.targetFor(versions, d, dt);
    const f = food.find(x => x.d === d), r = recovery.find(x => x.d === d), sl = sleep.find(x => x.d === d), w = weights.find(x => x.date === d);
    return { date: d, when, title, picture, day_type: dt, sessions: planned.map(s => ({ id: s.id, title: s.title, kind: s.kind, status: s.status })),
      kcal: kcalLine(when, f?.kcal ?? null, tg?.kcal ?? null, f?.completeness ?? null), protein_g: f?.protein_g ?? null, protein_target_g: tg?.protein_g ?? null,
      recovery: r?.recovery_score ?? null, hrv_ms: r?.hrv_ms ?? null, rhr: r?.rhr ?? null,
      sleep_hours: sl?.asleep_ms != null ? A.round(sl.asleep_ms / 3_600_000, 1) : null, weight_lb: w ? A.round(kgToLb(w.kg)) : null };
  });
  return c.json({ today: t, days });
});
