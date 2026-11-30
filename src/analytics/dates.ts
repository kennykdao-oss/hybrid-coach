// Calendar-day helpers on 'YYYY-MM-DD' strings. Pure UTC arithmetic: no DST or local-time pitfalls.
const DAY = 86_400_000;
const toMs = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const isIsoDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(toMs(d)).toISOString().slice(0, 10) === d;
export const addDays = (d: string, n: number) => new Date(toMs(d) + n * DAY).toISOString().slice(0, 10);
export const diffDays = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY);
export const weekday = (d: string) => new Date(toMs(d)).getUTCDay(); // 0 = Sunday
export function dateRange(from: string, to: string): string[] {
  const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out;
}
/** Local calendar date of an instant in an IANA time zone (handles DST and travel). */
export function localDate(instant: Date, tz: string): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
  return p; // en-CA formats as YYYY-MM-DD
}
export function localHour(instant: Date, tz: string): number {
  return +new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(instant);
}
/** Reporting week (Sun–Sat) that ends on or before `today`'s previous Saturday. */
export function lastCompleteWeek(today: string): { start: string; end: string } {
  const end = addDays(today, -((weekday(today) + 1) % 7 || 7));
  return { start: addDays(end, -6), end };
}
