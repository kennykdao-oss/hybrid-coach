import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { kcalLine, pictureFor } from "../src/analytics/today";
import { D1Shim } from "./d1shim";

describe("pictureFor", () => {
  it("today and later follow the schedule; past days show what happened", () => {
    expect(pictureFor("today", [{ kind: "lift", status: "planned" }], ["run"])).toBe("lift");
    expect(pictureFor("past", [{ kind: "lift", status: "planned" }], ["run"])).toBe("run");
    expect(pictureFor("past", [{ kind: "lift", status: "done" }], [])).toBe("lift");
    expect(pictureFor("past", [{ kind: "lift", status: "planned" }], [])).toBe("lift");
    expect(pictureFor("today", [{ kind: "lift", status: "skipped" }], [])).toBe("rest");
    expect(pictureFor("today", [], ["run"])).toBe("run");
    expect(pictureFor("future", [{ kind: "run", status: "planned" }, { kind: "lift", status: "planned" }], [])).toBe("lift");
    expect(pictureFor("future", [{ kind: "cond", status: "planned" }], [])).toBe("other");
    expect(pictureFor("future", [], [])).toBe("rest");
  });
});
describe("kcalLine", () => {
  it("today: left, over, no target, nothing logged yet", () => {
    expect(kcalLine("today", 1450, 2300, "provisional")).toEqual({ value: 850, caption: "kcal left", sub: "1,450 eaten", pct: 63 });
    expect(kcalLine("today", 2450, 2300, "provisional")).toEqual({ value: 150, caption: "kcal over", sub: "2,450 eaten", pct: 100 });
    expect(kcalLine("today", 1450, null, "provisional")).toEqual({ value: 1450, caption: "kcal eaten", sub: "No target set", pct: null });
    expect(kcalLine("today", null, 2300, null)).toEqual({ value: 2300, caption: "kcal target", sub: "No food logged yet", pct: null });
    expect(kcalLine("today", null, null, null)).toEqual({ value: null, caption: "No food logged", sub: "", pct: null });
  });
  it("past: eaten against the target, never a guess", () => {
    expect(kcalLine("past", 2420, 2300, "complete")).toEqual({ value: 2420, caption: "kcal eaten", sub: "120 over", pct: 100 });
    expect(kcalLine("past", 2100, 2300, "complete")).toEqual({ value: 2100, caption: "kcal eaten", sub: "200 under", pct: 91 });
    expect(kcalLine("past", 2310, 2300, "complete")).toMatchObject({ sub: "On target" });
    expect(kcalLine("past", 2310, null, "complete")).toEqual({ value: 2310, caption: "kcal eaten", sub: "No target set", pct: null });
    expect(kcalLine("past", 900, 2300, "partial")).toMatchObject({ value: 900, sub: "Partly logged" });
    expect(kcalLine("past", null, 2300, null)).toEqual({ value: null, caption: "No food logged", sub: "2,300 target", pct: null });
  });
  it("future: the target", () => {
    expect(kcalLine("future", null, 2300, null)).toEqual({ value: 2300, caption: "kcal target", sub: "Planned", pct: null });
    expect(kcalLine("future", null, null, null)).toEqual({ value: null, caption: "kcal target", sub: "No target set", pct: null });
  });
});

const TOKEN = "t".repeat(40);
let env: any;
const call = async (method: string, path: string, body?: unknown, token = TOKEN) => {
  const r = await app.request(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined }, env);
  return { status: r.status, body: await r.json() as any };
};
const run = (sql: string, ...p: any[]) => env.DB.db.prepare(sql).run(...p);
const at = (iso: string) => vi.setSystemTime(new Date(iso));
beforeEach(() => { env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, TZ_DEFAULT: "America/New_York" }; vi.useFakeTimers({ toFake: ["Date"] }); at("2026-12-22T17:00:00Z"); }); // Tue of week 2
const targets = () => { run("INSERT INTO target_version (id, effective_from, origin, created_at, updated_at) VALUES ('t','2026-12-01','manual','n','n')");
  run("INSERT INTO target_daytype (target_version_id, day_type, protein_g, carbs_g, fat_g) VALUES ('t','training',170,252,68),('t','rest',170,210,70)"); };
const block = () => call("POST", "/api/training/blocks", { start_date: "2026-12-14" });
const workout = (id: string, date: string, sport: string) => run("INSERT INTO whoop_workout (id, start_at, end_at, local_date, sport_name, synced_at) VALUES (?,?,?,?,?,'x')", id, date + "T12:00:00Z", date + "T13:00:00Z", date, sport);
const week = async () => (await call("GET", "/api/week")).body;
const day = async (d: string) => (await week()).days.find((x: any) => x.date === d);

describe("GET /api/week", () => {
  it("needs sign-in", async () => { expect((await call("GET", "/api/week", undefined, "")).status).toBe(401); });
  it("is Monday to Sunday of the owner's current week", async () => {
    await block();
    let w = await week(); expect(w.today).toBe("2026-12-22"); expect(w.days.map((d: any) => d.date)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(w.days.map((d: any) => d.when)).toEqual(["past", "today", "future", "future", "future", "future", "future"]);
    expect(w.days.map((d: any) => d.picture)).toEqual(["lift", "lift", "run", "lift", "lift", "other", "run"]);
    expect(w.days[3]).toMatchObject({ title: "Lower B, Deadlift", day_type: "training", sessions: [{ kind: "lift", status: "planned" }] });
    at("2026-12-28T04:30:00Z"); w = await week(); expect([w.today, w.days[0].date]).toEqual(["2026-12-27", "2026-12-21"]); // 11:30 PM Sunday in New York
    at("2026-12-28T05:30:00Z"); w = await week(); expect([w.today, w.days[0].date]).toEqual(["2026-12-28", "2026-12-28"]);
  });
  it("moving a workout moves its picture, title and calorie target", async () => {
    targets(); await block();
    const id = env.DB.db.prepare("SELECT id FROM training_session WHERE week = 2 AND slot = 'LB'").get().id;
    expect((await day("2026-12-24")).kcal.value).toBe(2300);
    await call("PATCH", "/api/training/sessions/" + id, { scheduled_date: "2026-12-25" });
    expect(await day("2026-12-24")).toMatchObject({ picture: "rest", title: "Rest day", day_type: "rest", sessions: [], kcal: { value: 2150 } });
    const fri = await day("2026-12-25"); expect(fri.sessions).toHaveLength(2); expect(fri.title).toBe("Lower B, Deadlift and Upper B, Incline + Back");
  });
  it("past days show what WHOOP recorded; a walk is not a workout", async () => {
    await block(); workout("w1", "2026-12-21", "running"); workout("w2", "2026-12-22", "walking");
    expect(await day("2026-12-21")).toMatchObject({ picture: "run", title: "Running" });
    workout("w3", "2026-12-21", "weightlifting"); expect(await day("2026-12-21")).toMatchObject({ picture: "lift", title: "Lower A, Squat and Running" });
    at("2026-12-23T17:00:00Z"); expect(await day("2026-12-22")).toMatchObject({ picture: "lift", title: "Upper A, Bench" });
  });
  it("works with no block and leaves missing numbers empty", async () => {
    const w = await week(); expect(w.days).toHaveLength(7);
    expect(w.days[1]).toMatchObject({ picture: "rest", title: "Rest day", sessions: [], protein_g: null, protein_target_g: null, recovery: null, sleep_hours: null, hrv_ms: null, rhr: null, weight_lb: null, kcal: { value: null, caption: "No food logged" } });
  });
  it("fills in food, weight and recovery for the right day", async () => {
    targets(); await block(); await call("POST", "/api/weight", { value: 182.4, unit: "lb", local_date: "2026-12-22" });
    run("INSERT INTO nutrition_day (local_date, kcal, protein_g, completeness, primary_source_id, created_at, updated_at) VALUES ('2026-12-22', 1450, 112, 'provisional', 'apple_health', 'n', 'n')");
    run("INSERT INTO whoop_cycle (id, start_at, local_date, synced_at) VALUES (1, 'x', '2026-12-21', 'x')");
    run("INSERT INTO whoop_sleep (id, local_date, nap, score_state, asleep_ms, synced_at) VALUES ('s', '2026-12-22', 0, 'SCORED', 25200000, 'x')");
    run("INSERT INTO whoop_recovery (cycle_id, sleep_id, score_state, recovery_score, hrv_ms, rhr, synced_at) VALUES (1, 's', 'SCORED', 66, 71.4, 51, 'x')");
    expect(await day("2026-12-22")).toMatchObject({ kcal: { value: 850, caption: "kcal left" }, protein_g: 112, protein_target_g: 170, weight_lb: 182.4, recovery: 66, sleep_hours: 7, hrv_ms: 71.4, rhr: 51 });
  });
});
