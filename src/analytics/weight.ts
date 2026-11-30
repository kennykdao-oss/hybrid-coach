import { addDays, dateRange, diffDays } from "./dates";
import { mean, theilSen } from "./stats";

export type WeighIn = { date: string; kg: number };

/** 7-day trailing average for each date; null when fewer than `minObs` weigh-ins in the window. Missing days are never interpolated. */
export function rollingAverage(weights: WeighIn[], from: string, to: string, window = 7, minObs = 4) {
  const byDate = new Map<string, number[]>();
  for (const w of weights) byDate.set(w.date, [...(byDate.get(w.date) ?? []), w.kg]);
  return dateRange(from, to).map(date => {
    const vals: number[] = [];
    for (let k = window - 1; k >= 0; k--) { const v = byDate.get(addDays(date, -k)); if (v) vals.push(mean(v)!); }
    return { date, avg: vals.length >= minObs ? mean(vals) : null, n: vals.length };
  });
}

export type Forecast =
  | { status: "ok"; trendKg: number; ratePerWeekKg: number; rateLoKg: number; rateHiKg: number; n: number;
      daysMid: number; daysFast: number; daysSlow: number | null }
  | { status: "insufficient_data" | "not_losing" | "phase_not_cut" | "too_fast"; reason: string; n: number };

/** Goal forecast from a robust slope over `lookbackDays`. Informational only; never used to set targets. */
export function forecastGoal(opts: { weights: WeighIn[]; today: string; goalKg: number; phase: string;
  lookbackDays?: number; minWeighIns?: number }): Forecast {
  const lookback = opts.lookbackDays ?? 21, minN = opts.minWeighIns ?? 12;
  const recent = opts.weights.filter(w => w.date > addDays(opts.today, -lookback) && w.date <= opts.today);
  if (opts.phase !== "cut") return { status: "phase_not_cut", reason: "Forecasts run only during a cut phase.", n: recent.length };
  if (recent.length < minN) return { status: "insufficient_data", reason: `Needs ≥ ${minN} weigh-ins in ${lookback} days (has ${recent.length}).`, n: recent.length };
  const ts = theilSen(recent.map(w => [diffDays(opts.today, w.date), w.kg]));
  if (!ts) return { status: "insufficient_data", reason: "Not enough distinct days.", n: recent.length };
  const trend = mean(recent.filter(w => w.date > addDays(opts.today, -7)).map(w => w.kg)) ?? recent[recent.length - 1]!.kg;
  if (ts.slope >= 0) return { status: "not_losing", reason: "Trend is flat or rising; no goal date is projected.", n: recent.length };
  if (-ts.slope * 7 > trend * 0.01) return { status: "too_fast", reason: "Losing > 1% of body weight per week: under-fueling check instead of a forecast.", n: recent.length };
  const toGo = trend - opts.goalKg;
  const days = (m: number) => (m < 0 ? Math.max(0, toGo / -m) : null);
  return { status: "ok", trendKg: trend, ratePerWeekKg: ts.slope * 7, rateLoKg: ts.lo * 7, rateHiKg: ts.hi * 7, n: recent.length,
    daysMid: days(ts.slope)!, daysFast: days(ts.lo)!, daysSlow: days(ts.hi) };
}
