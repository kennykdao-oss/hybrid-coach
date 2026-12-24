// Wording and picture choice for the Today screen. Pure; every number it returns is final (the browser only prints it).
export type Picture = "lift" | "run" | "other" | "rest";
export type When = "past" | "today" | "future";
export const PICTURES: Picture[] = ["lift", "run", "other", "rest"]; // first match wins when a day has several workouts
export const pictureOf = (kind: "lift" | "run" | "cond"): Picture => (kind === "cond" ? "other" : kind);

/** The schedule decides today and later; past days show what was recorded or marked done, falling back to the schedule. */
export function pictureFor(when: When, planned: { kind: "lift" | "run" | "cond"; status: string }[], recorded: Picture[]): Picture {
  const plan = planned.filter(p => p.status !== "skipped").map(p => pictureOf(p.kind));
  const did = [...recorded, ...planned.filter(p => p.status === "done").map(p => pictureOf(p.kind))];
  const from = when === "past" ? (did.length ? did : plan) : plan.length ? plan : did;
  return PICTURES.find(p => from.includes(p)) ?? "rest";
}

const ON_TARGET_KCAL = 50;
/** The one calorie number for a day. `value` is null when nothing was logged and there is nothing honest to show. */
export function kcalLine(when: When, kcal: number | null, target: number | null, completeness: string | null): { value: number | null; caption: string; sub: string; pct: number | null } {
  const n = (x: number) => Math.round(x).toLocaleString("en-US");
  if (when === "future") return target == null ? { value: null, caption: "kcal target", sub: "No target set", pct: null } : { value: Math.round(target), caption: "kcal target", sub: "Planned", pct: null };
  if (kcal == null) {
    if (when === "today" && target != null) return { value: Math.round(target), caption: "kcal target", sub: "No food logged yet", pct: null };
    return { value: null, caption: "No food logged", sub: target != null ? `${n(target)} target` : "", pct: null };
  }
  const eaten = { value: Math.round(kcal), caption: "kcal eaten" };
  const partial = completeness === "partial" || completeness === "needs_review";
  const pct = target ? Math.min(100, Math.round((kcal / target) * 100)) : null;
  if (when === "past" && partial) return { ...eaten, sub: "Partly logged", pct };
  if (target == null) return { ...eaten, sub: "No target set", pct: null };
  const diff = Math.round(kcal) - Math.round(target);
  if (when === "today") return { value: Math.abs(diff), caption: diff > 0 ? "kcal over" : "kcal left", sub: `${n(kcal)} eaten`, pct };
  return { ...eaten, sub: Math.abs(diff) <= ON_TARGET_KCAL ? "On target" : `${n(Math.abs(diff))} ${diff > 0 ? "over" : "under"}`, pct };
}
