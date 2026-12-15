// Training math (D-039). Pure functions: loads are stored in kg; display values are rounded to the plate step of the unit.
// The LLM never computes these numbers.
import { KG_PER_LB } from "../units";
import { addDays, diffDays } from "./dates";

export type Unit = "lb" | "kg";
export const PLATE: Record<Unit, number> = { lb: 5, kg: 2.5 };
export const BAR: Record<Unit, number> = { lb: 45, kg: 20 };

export const kgTo = (kg: number, unit: Unit) => (unit === "kg" ? kg : kg / KG_PER_LB);
export const toKg = (v: number, unit: Unit) => (unit === "kg" ? v : v * KG_PER_LB);
/** Display value with one decimal (what was logged, unrounded to plates). */
export const show = (kg: number | null | undefined, unit: Unit) => (kg == null ? null : Math.round(kgTo(kg, unit) * 10) / 10);
/** Nearest loadable weight in the display unit (5 lb / 2.5 kg steps). */
export const plate = (kg: number | null | undefined, unit: Unit) => (kg == null ? null : Math.round(kgTo(kg, unit) / PLATE[unit]) * PLATE[unit]);

export type TopSet = { week: number; kg: number; reps: number | null; rpe: number | null };

/** Back-off load: a share (default 90%) of the top set actually lifted that day, rounded to the plate. */
export const backoff = (topKg: number | null, unit: Unit, pct = 0.9) => (topKg == null ? null : plate(topKg * pct, unit));

/**
 * Next top set. Needs a logged top set; with none, returns null (week 1 is for finding the weight — never a guess).
 * At or under last week's target RPE → full step (lower body 10 lb / 5 kg, upper 5 lb / 2.5 kg);
 * up to half a point over → small step (5 lb / 2.5 kg); harder, or RPE not logged → hold.
 */
export function suggestTop(last: TopSet | null, lastTargetRpe: number | null, lower: boolean, unit: Unit) {
  if (!last) return { value: null as number | null, step: 0, reason: "no_top_set" as const };
  const small = PLATE[unit], full = lower ? small * 2 : small;
  let step = 0, reason: "easy" | "on_target" | "hard" | "no_rpe";
  if (last.rpe == null || lastTargetRpe == null) reason = "no_rpe";
  else if (last.rpe <= lastTargetRpe) { step = full; reason = "easy"; }
  else if (last.rpe <= lastTargetRpe + 0.5) { step = small; reason = "on_target"; }
  else reason = "hard";
  return { value: (plate(last.kg, unit) as number) + step, step, reason };
}

/** Heaviest top set (ties: the later week). */
export function bestTop(tops: TopSet[]): TopSet | null {
  let b: TopSet | null = null;
  for (const t of tops) if (t.kg != null && (!b || t.kg > b.kg || (t.kg === b.kg && t.week > b.week))) b = t;
  return b;
}
/** Deload load: a share (default 60%) of the best top set from the training weeks, rounded to the plate. */
export const deload = (bestKg: number | null, unit: Unit, pct = 0.6) => (bestKg == null ? null : plate(bestKg * pct, unit));

/** Optional warm-up ladder before a top set: empty bar × 5, 60% × 5, 80% × 3. Never heavier than the bar for the first row. */
export function warmups(topKg: number | null, unit: Unit) {
  const p = (x: number) => (topKg == null ? null : Math.max(BAR[unit], plate(topKg * x, unit) as number));
  return [{ label: "bar", value: BAR[unit], reps: 5 }, { label: "60%", value: p(0.6), reps: 5 }, { label: "80%", value: p(0.8), reps: 3 }];
}

// ---------------- accessories: owner changes ----------------
/** `ss`: superset group. Exercises in a session that share it are done back to back, each logged with its own weight and reps. */
export type Accessory = { key: string; name: string; sets: number[]; reps: string; rpe: string; opt: boolean; added?: boolean; ss?: string | null };
export type Change = { scope: "session" | "block"; from_week: number; session_id: string | null; op: "add" | "edit" | "remove"; exercise_key: string; data: Partial<Accessory> | null };

/** The accessory list for one session: block-scope changes from their week on, then this session's own changes, each in created order. */
export function applyChanges(base: Accessory[], changes: Change[], week: number, sessionId: string): Accessory[] {
  let list = base.map(a => ({ ...a, sets: a.sets.slice() }));
  const relevant = [...changes.filter(c => c.scope === "block" && c.from_week <= week), ...changes.filter(c => c.scope === "session" && c.session_id === sessionId)];
  for (const c of relevant) {
    if (c.op === "remove") list = list.filter(a => a.key !== c.exercise_key);
    else if (c.op === "add" && c.data && !list.some(a => a.key === c.exercise_key)) list.push({ ...(c.data as Accessory), key: c.exercise_key, added: true });
    else if (c.op === "edit" && c.data) list = list.map(a => (a.key === c.exercise_key ? { ...a, ...c.data, key: a.key, sets: (c.data!.sets ?? a.sets).slice() } : a));
  }
  return list;
}
/** Session order with superset partners placed together (at the first partner's position). A group with one exercise left is a normal exercise. */
export function groupSupersets<A extends { key: string; ss?: string | null }>(list: A[]): { ss: string | null; items: A[] }[] {
  const count = new Map<string, number>();
  for (const a of list) if (a.ss) count.set(a.ss, (count.get(a.ss) ?? 0) + 1);
  const out: { ss: string | null; items: A[] }[] = [], seen = new Set<string>();
  for (const a of list) {
    if (a.ss && (count.get(a.ss) ?? 0) > 1) { if (seen.has(a.ss)) continue; seen.add(a.ss); out.push({ ss: a.ss, items: list.filter(x => x.ss === a.ss) }); }
    else out.push({ ss: null, items: [a] });
  }
  return out;
}

// ---------------- runs ----------------
const ZONES = ["zone_zero_milli", "zone_one_milli", "zone_two_milli", "zone_three_milli", "zone_four_milli", "zone_five_milli"];
/** Share of a workout's time per WHOOP heart-rate zone (0–5), and how much was over the zone-2 cap. Null when zones are missing. */
export function zoneShare(z: Record<string, number | null | undefined> | null) {
  if (!z) return null;
  const ms = ZONES.map(k => Math.max(0, z[k] ?? 0)), tot = ms.reduce((a, b) => a + b, 0);
  if (!tot) return null;
  const pct = ms.map(m => Math.round((m / tot) * 100));
  return { pct, over_cap_pct: Math.round(((ms[3]! + ms[4]! + ms[5]!) / tot) * 100) };
}
export const M_PER_MILE = 1609.344;
/** Pace in seconds per mile (or km). */
export const pace = (seconds: number | null, meters: number | null, per: "mi" | "km" = "mi") =>
  seconds && meters ? Math.round(seconds / (meters / (per === "mi" ? M_PER_MILE : 1000))) : null;

// ---------------- calendar ----------------
/** Week (1-based) and weekday (0 = Monday) of `date` inside a block starting on `start`, or null outside it. */
export function blockPos(start: string, totalWeeks: number, date: string) {
  const d = diffDays(start, date);
  if (d < 0 || d >= totalWeeks * 7) return null;
  return { week: Math.floor(d / 7) + 1, day: d % 7 };
}
export const blockDate = (start: string, week: number, day: number) => addDays(start, (week - 1) * 7 + day);
/** A date is a training day (training-day macros) when any session that isn't skipped is scheduled on it. */
export function scheduleDayTypes(sessions: { scheduled_date: string; status: string; visible: boolean }[]) {
  const m = new Map<string, "training" | "rest">();
  for (const s of sessions) if (s.visible) { if (s.status !== "skipped") m.set(s.scheduled_date, "training"); else if (!m.has(s.scheduled_date)) m.set(s.scheduled_date, "rest"); }
  return m;
}
/** Sessions that collide with an event (holiday / trip / busy), for the week view and the check-in. */
export function collisions<S extends { scheduled_date: string; status: string }>(sessions: S[], events: { start_date: string; end_date: string | null; title: string }[]) {
  return sessions.filter(s => s.status === "planned").flatMap(s => {
    const ev = events.filter(e => e.start_date <= s.scheduled_date && s.scheduled_date <= (e.end_date ?? e.start_date));
    return ev.length ? [{ session: s, events: ev.map(e => e.title) }] : [];
  });
}
export const LOW_RECOVERY = 50;
