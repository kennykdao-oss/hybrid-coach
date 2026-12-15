import { describe, expect, it } from "vitest";
import { T } from "../src/analytics";

const LB = 0.45359237, kg = (lb: number) => lb * LB;

describe("loads and plates", () => {
  it("rounds to 5 lb / 2.5 kg and converts exactly", () => {
    expect(T.plate(kg(157.5), "lb")).toBe(160);
    expect(T.plate(kg(152.4), "lb")).toBe(150);
    expect(T.plate(100, "kg")).toBe(100);
    expect(T.plate(101.2, "kg")).toBe(100);
    expect(T.plate(101.3, "kg")).toBe(102.5);
    expect(T.show(kg(172.5), "lb")).toBe(172.5);
    expect(T.toKg(225, "lb")).toBeCloseTo(102.058, 3);
    expect(T.plate(null, "lb")).toBeNull();
  });
  it("back-offs are 90% of the top set actually lifted, rounded to the plate", () => {
    expect(T.backoff(kg(175), "lb")).toBe(160);   // 157.5 → 160
    expect(T.backoff(kg(215), "lb")).toBe(195);   // 193.5 → 195
    expect(T.backoff(100, "kg")).toBe(90);
    expect(T.backoff(null, "lb")).toBeNull();
  });
});

describe("next top set", () => {
  const top = (lb: number, rpe: number | null, week = 1) => ({ week, kg: kg(lb), reps: 5, rpe });
  it("never guesses without a logged top set", () => {
    expect(T.suggestTop(null, 7, true, "lb")).toEqual({ value: null, step: 0, reason: "no_top_set" });
  });
  it("adds a full step when last week was at or under target", () => {
    expect(T.suggestTop(top(205, 7), 7, true, "lb")).toMatchObject({ value: 215, reason: "easy" });   // lower +10
    expect(T.suggestTop(top(165, 6.5), 7, false, "lb")).toMatchObject({ value: 170, reason: "easy" }); // upper +5
    expect(T.suggestTop({ week: 1, kg: 100, reps: 5, rpe: 7 }, 7, true, "kg")).toMatchObject({ value: 105 });
  });
  it("adds a small step up to half a point over, holds when harder or RPE missing", () => {
    expect(T.suggestTop(top(205, 7.5), 7, true, "lb")).toMatchObject({ value: 210, reason: "on_target" });
    expect(T.suggestTop(top(205, 8.5), 7, true, "lb")).toMatchObject({ value: 205, reason: "hard" });
    expect(T.suggestTop(top(205, null), 7, true, "lb")).toMatchObject({ value: 205, reason: "no_rpe" });
  });
});

describe("deload", () => {
  it("is 60% of the best top set from the training weeks", () => {
    const b = T.bestTop([{ week: 1, kg: kg(205), reps: 5, rpe: 7 }, { week: 3, kg: kg(225), reps: 4, rpe: 8 }, { week: 4, kg: kg(225), reps: 3, rpe: 8.5 }]);
    expect(b?.week).toBe(4);
    expect(T.deload(b!.kg, "lb")).toBe(135);   // 135
    expect(T.deload(kg(215), "lb")).toBe(130); // 129 → 130
    expect(T.deload(null, "lb")).toBeNull();
    expect(T.bestTop([])).toBeNull();
  });
});

describe("warm-ups", () => {
  it("bar, 60%, 80% of the planned top set; nothing below the bar; blanks when there is no top set", () => {
    expect(T.warmups(kg(225), "lb").map(w => w.value)).toEqual([45, 135, 180]);
    expect(T.warmups(kg(60), "lb").map(w => w.value)).toEqual([45, 45, 50]);
    expect(T.warmups(null, "kg").map(w => w.value)).toEqual([20, null, null]);
  });
});

describe("accessory changes", () => {
  const base = [{ key: "rdl", name: "RDL", sets: [3, 3, 3, 3], reps: "8", rpe: "8", opt: false }, { key: "lc", name: "Leg Curl", sets: [3, 3, 3, 3], reps: "12", rpe: "8", opt: true }];
  const ch = (o: Partial<T.Change>): T.Change => ({ scope: "block", from_week: 1, session_id: null, op: "edit", exercise_key: "rdl", data: null, ...o });
  it("block changes apply from their week on; session changes only to that session", () => {
    const changes = [ch({ from_week: 2, op: "edit", data: { sets: [4, 4, 4, 4] } }), ch({ scope: "session", session_id: "s1", op: "remove", exercise_key: "lc" }),
      ch({ scope: "session", session_id: "s1", op: "add", exercise_key: "x1", data: { name: "Leg Extension", sets: [3, 3, 3, 3], reps: "12", rpe: "8", opt: false } })];
    expect(T.applyChanges(base, changes, 1, "s1").map(a => a.key)).toEqual(["rdl", "x1"]);
    expect(T.applyChanges(base, changes, 1, "s1")[0]!.sets[0]).toBe(3);
    expect(T.applyChanges(base, changes, 2, "s2").map(a => [a.key, a.sets[1]])).toEqual([["rdl", 4], ["lc", 3]]);
    expect(T.applyChanges(base, changes, 1, "s1")[1]!.added).toBe(true);
  });
  it("does not mutate the base list and ignores edits to missing exercises", () => {
    T.applyChanges(base, [ch({ data: { sets: [9, 9, 9, 9] } }), ch({ exercise_key: "nope", data: { name: "x" } })], 1, "s");
    expect(base[0]!.sets[0]).toBe(3);
  });
});

describe("runs", () => {
  it("zone share and time over the zone-2 cap; missing zones are null, not zero", () => {
    const z = T.zoneShare({ zone_zero_milli: 0, zone_one_milli: 60000, zone_two_milli: 300000, zone_three_milli: 30000, zone_four_milli: 10000, zone_five_milli: 0 });
    expect(z).toEqual({ pct: [0, 15, 75, 8, 3, 0], over_cap_pct: 10 });
    expect(T.zoneShare(null)).toBeNull();
    expect(T.zoneShare({})).toBeNull();
  });
  it("pace per mile", () => {
    expect(T.pace(1800, 4828.032)).toBe(600); // 3 mi in 30:00 → 10:00/mi
    expect(T.pace(null, 1000)).toBeNull();
  });
});

describe("calendar", () => {
  it("block position and dates", () => {
    expect(T.blockPos("2026-12-14", 5, "2026-12-25")).toEqual({ week: 2, day: 4 });
    expect(T.blockPos("2026-12-14", 5, "2027-01-18")).toBeNull();
    expect(T.blockPos("2026-12-14", 5, "2026-12-13")).toBeNull();
    expect(T.blockDate("2026-12-14", 5, 6)).toBe("2027-01-17");
  });
  it("a day with any non-skipped session is a training day; only-skipped days are rest", () => {
    const m = T.scheduleDayTypes([{ scheduled_date: "a", status: "planned", visible: true }, { scheduled_date: "b", status: "skipped", visible: true },
      { scheduled_date: "a", status: "skipped", visible: true }, { scheduled_date: "c", status: "planned", visible: false }]);
    expect(Object.fromEntries(m)).toEqual({ a: "training", b: "rest" });
  });
  it("flags planned sessions that land on events", () => {
    const c = T.collisions([{ scheduled_date: "2026-12-25", status: "planned", id: 1 }, { scheduled_date: "2026-12-25", status: "done", id: 2 }, { scheduled_date: "2026-12-30", status: "planned", id: 3 }],
      [{ title: "Christmas", start_date: "2026-12-25", end_date: null }, { title: "Trip", start_date: "2026-12-29", end_date: "2026-12-31" }]);
    expect(c.map(x => [x.session.id, x.events])).toEqual([[1, ["Christmas"]], [3, ["Trip"]]]);
  });
});

describe("supersets", () => {
  it("places partners together and drops a group of one", () => {
    const L = [{ key: "a" }, { key: "b", ss: "g" }, { key: "c" }, { key: "d", ss: "g" }, { key: "e", ss: "h" }];
    expect(T.groupSupersets(L).map(g => [g.ss, g.items.map(i => i.key)])).toEqual([[null, ["a"]], ["g", ["b", "d"]], [null, ["c"]], [null, ["e"]]]);
  });
});
