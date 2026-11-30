export const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) throw new Error("empty");
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}
/** Theil–Sen slope estimator (robust to outlier weigh-ins). x in days. Returns median + 20/80% slope quantiles. */
export function theilSen(pts: [number, number][]): { slope: number; lo: number; hi: number; n: number } | null {
  const s: number[] = [];
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const dx = pts[j]![0] - pts[i]![0]; if (dx !== 0) s.push((pts[j]![1] - pts[i]![1]) / dx);
  }
  if (s.length < 3) return null;
  s.sort((a, b) => a - b);
  return { slope: quantile(s, 0.5), lo: quantile(s, 0.2), hi: quantile(s, 0.8), n: pts.length };
}
export const round = (x: number, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp;
