import { mean } from "./stats";
const KCAL_PER_KG = 7700; // ≈3,500 kcal/lb; a rough energy-density assumption, stated in the output

/**
 * Observed maintenance ≈ mean counted intake + (trend change kg/day × 7,700).
 * Refuses (returns status != ok) when coverage is low, weekends are under-logged, the window is short,
 * or the result is physiologically implausible for the activity level (audit finding: logs can under-capture intake).
 */
export function estimateMaintenance(o: { intakeKcal: number[]; days: number; trendStartKg: number; trendEndKg: number;
  coveragePct: number; weekendBiased: boolean; bmrKcal: number; minDays?: number }) {
  const minDays = o.minDays ?? 21;
  const intake = mean(o.intakeKcal);
  if (o.days < minDays) return { status: "insufficient_data" as const, reason: `Needs ≥ ${minDays} days (has ${o.days}).` };
  if (intake == null || o.coveragePct < 0.8) return { status: "low_coverage" as const, reason: `Only ${Math.round(o.coveragePct * 100)}% of days are fully logged; need ≥ 80%.` };
  if (o.weekendBiased) return { status: "weekend_bias" as const, reason: "Missing days cluster on weekends, so logged intake likely under-states true intake." };
  const est = intake + ((o.trendStartKg - o.trendEndKg) / o.days) * KCAL_PER_KG;
  if (est < o.bmrKcal * 1.3) return { status: "implausible" as const, estimateKcal: Math.round(est),
    reason: `Implied maintenance (${Math.round(est)} kcal) is below 1.3 × estimated BMR (${Math.round(o.bmrKcal * 1.3)}): intake is probably under-captured, or energy availability is low. Not used for targets.` };
  const halfWidth = Math.max(150, est * 0.06);
  return { status: "ok" as const, estimateKcal: Math.round(est), lowKcal: Math.round(est - halfWidth), highKcal: Math.round(est + halfWidth),
    assumptions: "Energy density of weight change ≈ 7,700 kcal/kg; counted days only; trend from 7-day averages." };
}
/** Mifflin–St Jeor BMR (kcal/day). */
export const bmrMifflin = (kg: number, cm: number, age: number, sex: "male" | "female") => 10 * kg + 6.25 * cm - 5 * age + (sex === "male" ? 5 : -161);
