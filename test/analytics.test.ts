import { describe, expect, it } from "vitest";
import * as A from "../src/analytics";
import { kgToLb, lbToKg, kjToKcal } from "../src/units";

describe("units", () => {
  it("converts lb↔kg exactly and round-trips", () => {
    expect(lbToKg(1)).toBe(0.45359237);
    for (const lb of [100, 160, 172.4, 250.9]) expect(kgToLb(lbToKg(lb))).toBeCloseTo(lb, 10);
  });
  it("converts kJ to kcal", () => expect(kjToKcal(4184)).toBeCloseTo(1000, 10));
});

describe("dates", () => {
  it("adds days across DST and year boundaries without drift", () => {
    expect(A.addDays("2027-03-13", 1)).toBe("2027-03-14");  // US spring-forward
    expect(A.addDays("2026-11-01", 1)).toBe("2026-11-02");  // fall-back
    expect(A.addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(A.diffDays("2026-03-01", "2026-11-01")).toBe(245);
  });
  it("maps instants to the local calendar day by time zone (travel)", () => {
    const t = new Date("2027-02-10T03:30:00Z");
    expect(A.localDate(t, "America/New_York")).toBe("2027-02-09");
    expect(A.localDate(t, "Asia/Seoul")).toBe("2027-02-10");
    // 23:00 ET in both EST and EDT
    expect(A.localHour(new Date("2027-01-15T04:00:00Z"), "America/New_York")).toBe(23);
    expect(A.localHour(new Date("2027-07-15T03:00:00Z"), "America/New_York")).toBe(23);
  });
  it("reporting week is the previous Sun–Sat", () => {
    expect(A.lastCompleteWeek("2027-03-14")).toEqual({ start: "2027-03-07", end: "2027-03-13" }); // Sunday
    expect(A.lastCompleteWeek("2027-03-13")).toEqual({ start: "2027-02-28", end: "2027-03-06" }); // Saturday: week not complete
    expect(A.lastCompleteWeek("2027-03-15")).toEqual({ start: "2027-03-07", end: "2027-03-13" }); // Monday
  });
});

describe("rolling average", () => {
  const w = (date: string, lb: number) => ({ date, kg: lbToKg(lb) });
  it("averages observed days only and never interpolates", () => {
    const ws = [w("2027-01-01", 170), w("2027-01-02", 172), w("2027-01-04", 171), w("2027-01-07", 169)];
    const r = A.rollingAverage(ws, "2027-01-07", "2027-01-07");
    expect(r[0]!.n).toBe(4);
    expect(kgToLb(r[0]!.avg!)).toBeCloseTo(170.5, 6);
  });
  it("returns null with fewer than 4 weigh-ins in the window", () => {
    const r = A.rollingAverage([w("2027-01-01", 170), w("2027-01-05", 171), w("2027-01-07", 169)], "2027-01-07", "2027-01-07");
    expect(r[0]!.avg).toBeNull();
  });
});

describe("forecast", () => {
  const series = (days: number, start: number, perWeek: number, noise = 0) =>
    Array.from({ length: days }, (_, i) => ({ date: A.addDays("2027-02-01", i), kg: lbToKg(start + (perWeek / 7) * i + (i % 3 - 1) * noise) }));
  it("projects a goal date from a steady loss and responds to a changed trend", () => {
    const f = A.forecastGoal({ weights: series(28, 172, -0.75), today: "2027-02-28", goalKg: lbToKg(160), phase: "cut" });
    expect(f.status).toBe("ok");
    if (f.status === "ok") { expect(kgToLb(f.ratePerWeekKg)).toBeCloseTo(-0.75, 1); expect(f.daysMid).toBeGreaterThan(80); }
    const g = A.forecastGoal({ weights: series(28, 172, -1.5), today: "2027-02-28", goalKg: lbToKg(160), phase: "cut" });
    if (f.status === "ok" && g.status === "ok") expect(g.daysMid).toBeLessThan(f.daysMid);
  });
  it("refuses with insufficient data, outside a cut, when not losing, and when too fast", () => {
    expect(A.forecastGoal({ weights: series(8, 172, -1), today: "2027-02-08", goalKg: lbToKg(160), phase: "cut" }).status).toBe("insufficient_data");
    expect(A.forecastGoal({ weights: series(28, 172, -1), today: "2027-02-28", goalKg: lbToKg(160), phase: "maintenance" }).status).toBe("phase_not_cut");
    expect(A.forecastGoal({ weights: series(28, 172, 0.3), today: "2027-02-28", goalKg: lbToKg(160), phase: "cut" }).status).toBe("not_losing");
    expect(A.forecastGoal({ weights: series(28, 172, -3), today: "2027-02-28", goalKg: lbToKg(160), phase: "cut" }).status).toBe("too_fast");
  });
  it("is robust to a single outlier weigh-in", () => {
    const s = series(21, 172, -0.75); s[10] = { ...s[10]!, kg: lbToKg(180) };
    const f = A.forecastGoal({ weights: s, today: s[20]!.date, goalKg: lbToKg(160), phase: "cut" });
    expect(f.status).toBe("ok"); if (f.status === "ok") expect(kgToLb(f.ratePerWeekKg)).toBeCloseTo(-0.75, 1);
  });
});

describe("targets", () => {
  const versions: A.TargetVersion[] = [
    { id: "v1", effective_from: "2027-01-03", effective_to: "2027-02-21", byType: { training: { protein_g: 175, carbs_g: 320, fat_g: 85 }, rest: { protein_g: 175, carbs_g: 245, fat_g: 85 } } },
    { id: "v2", effective_from: "2027-02-21", effective_to: null, byType: { training: { protein_g: 175, carbs_g: 270, fat_g: 75 }, rest: { protein_g: 175, carbs_g: 195, fat_g: 75 } } },
    { id: "h", effective_from: "2022-07-12", effective_to: "2023-01-01", byType: { all: { protein_g: 170, carbs_g: 300, fat_g: 85 } } },
  ];
  const plan: A.PlanDay[] = [0, 1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, day_type: [1, 2, 4, 5].includes(d) ? "training" : "rest" }));
  it("applies the version in effect that day (history is never rewritten)", () => {
    expect(A.targetFor(versions, "2027-02-20", "training")!.kcal).toBe(4 * 175 + 4 * 320 + 9 * 85);
    expect(A.targetFor(versions, "2027-02-21", "training")!.kcal).toBe(4 * 175 + 4 * 270 + 9 * 75);
    expect(A.targetFor(versions, "2022-08-01", "rest")!.kcal).toBe(2645); // historical single target
    expect(A.targetFor(versions, "2023-06-01", "rest")).toBeNull();
  });
  it("classifies days from the plan with overrides", () => {
    expect(A.dayTypeFor("2027-03-15", plan)).toBe("training"); // Monday
    expect(A.dayTypeFor("2027-03-17", plan)).toBe("rest");     // Wednesday
    expect(A.dayTypeFor("2027-03-17", plan, "training")).toBe("training");
  });
});

describe("adherence", () => {
  it("penalises under-eating like over-eating", () => {
    expect(A.kcalScore(2000, 2000)).toBe(100);
    expect(A.kcalScore(2090, 2000)).toBe(100);
    expect(A.kcalScore(1700, 2000)).toBe(A.kcalScore(2300, 2000));
    expect(A.kcalScore(1400, 2000)).toBe(0);
  });
  it("protein is one-sided", () => {
    expect(A.proteinScore(200, 175)).toBe(100);
    expect(A.proteinScore(131.25, 175)).toBe(0);
    expect(A.proteinScore(153.125, 175)).toBe(50);
  });
});

describe("completeness", () => {
  const mk = (pairs: [string, string][]) => new Map(pairs.map(([d, c]) => [d, { date: d, kcal: 2000, completeness: c }]));
  const week = A.dateRange("2027-03-07", "2027-03-13");
  it("missing days are reported, not zero; eligibility needs 5 counted incl. a weekend day", () => {
    const m = mk([["2027-03-08", "complete"], ["2027-03-09", "complete"], ["2027-03-10", "complete"], ["2027-03-11", "complete"], ["2027-03-12", "complete"], ["2027-03-13", "partial"]]);
    const c = A.coverage(week, m);
    expect(c).toMatchObject({ counted: 5, weekendCounted: 0, partial: 1, missing: 1, eligibleForTargetChange: false });
    m.set("2027-03-07", { date: "2027-03-07", kcal: 2100, completeness: "estimated" });
    expect(A.coverage(week, m).eligibleForTargetChange).toBe(true);
  });
  it("detects weekend-clustered missingness", () => {
    const dates = A.dateRange("2027-01-03", "2027-03-27");
    const m = new Map(dates.filter(d => ![0, 6].includes(A.weekday(d)) || A.weekday(d) === 0 && d < "2027-01-20").map(d => [d, { date: d, kcal: 2000, completeness: "complete" }]));
    expect(A.weekendBias(dates, m).biased).toBe(true);
  });
});

describe("maintenance estimate", () => {
  const base = { days: 28, coveragePct: 0.95, weekendBiased: false, bmrKcal: 1720 };
  it("estimates from intake + trend with a range", () => {
    const r = A.estimateMaintenance({ ...base, intakeKcal: Array(26).fill(2600), trendStartKg: 78, trendEndKg: 77.6 });
    expect(r.status).toBe("ok"); if (r.status === "ok") expect(r.estimateKcal).toBe(Math.round(2600 + (0.4 / 28) * 7700));
  });
  it("refuses implausible results (the audit pattern: ~1,350 kcal logged while losing slowly)", () => {
    const r = A.estimateMaintenance({ ...base, intakeKcal: Array(26).fill(1350), trendStartKg: 76, trendEndKg: 75.85 });
    expect(r.status).toBe("implausible");
  });
  it("refuses low coverage and weekend bias", () => {
    expect(A.estimateMaintenance({ ...base, coveragePct: 0.6, intakeKcal: [2500], trendStartKg: 78, trendEndKg: 78 }).status).toBe("low_coverage");
    expect(A.estimateMaintenance({ ...base, weekendBiased: true, intakeKcal: Array(20).fill(2500), trendStartKg: 78, trendEndKg: 78 }).status).toBe("weekend_bias");
  });
});
