import { weekday } from "./dates";

export type NutritionDay = { date: string; kcal: number | null; completeness: string };
export const COUNTED = new Set(["complete", "estimated", "corrected"]);

/** Coverage summary for a window. Only counted days enter averages; everything else is reported, never treated as zero. */
export function coverage(dates: string[], days: Map<string, NutritionDay>) {
  let counted = 0, weekendCounted = 0, partial = 0, missing = 0, review = 0;
  const missingByWeekday = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dates) {
    const n = days.get(d);
    if (!n) { missing++; missingByWeekday[weekday(d)]!++; continue; }
    if (COUNTED.has(n.completeness)) { counted++; if ([0, 6].includes(weekday(d))) weekendCounted++; }
    else if (n.completeness === "needs_review") review++;
    else partial++;
  }
  return { days: dates.length, counted, weekendCounted, partial, missing, needsReview: review, missingByWeekday,
    eligibleForTargetChange: counted >= 5 && weekendCounted >= 1 };
}

/** Flags when missing days cluster on weekends, which biases averages low (audit finding). */
export function weekendBias(dates: string[], days: Map<string, NutritionDay>) {
  const isWknd = (d: string) => [0, 6].includes(weekday(d));
  const rate = (pred: (d: string) => boolean) => {
    const ds = dates.filter(pred); if (!ds.length) return null;
    return ds.filter(d => !COUNTED.has(days.get(d)?.completeness ?? "")).length / ds.length;
  };
  const weekend = rate(isWknd), weekdayRate = rate(d => !isWknd(d));
  return { weekendMissingRate: weekend, weekdayMissingRate: weekdayRate,
    biased: weekend != null && weekdayRate != null && weekend - weekdayRate >= 0.2 };
}
