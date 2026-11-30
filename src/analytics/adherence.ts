/** Calories: 100 within ±5% of the day's target, linear to 0 at ±25%. Symmetric, so under-eating is penalised like over-eating. */
export function kcalScore(actual: number, target: number): number {
  const e = Math.abs(actual - target) / target;
  return e <= 0.05 ? 100 : e >= 0.25 ? 0 : Math.round(100 * (1 - (e - 0.05) / 0.2));
}
/** Protein: 100 at or above target, linear to 0 at 75% of target. Over is never penalised. */
export function proteinScore(actual: number, target: number): number {
  return actual >= target ? 100 : actual <= 0.75 * target ? 0 : Math.round((100 * (actual - 0.75 * target)) / (0.25 * target));
}
