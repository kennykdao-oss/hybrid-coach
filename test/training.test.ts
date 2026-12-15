import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40);
let env: any;
const call = async (method: string, path: string, body?: unknown, token = TOKEN) => {
  const r = await app.request(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined }, env);
  return { status: r.status, body: await r.json() as any };
};
const q = (sql: string, ...p: any[]) => env.DB.db.prepare(sql).all(...p) as any[];
const LB = 0.45359237;
const START = "2026-12-14";

async function setup() {
  const b = await call("POST", "/api/training/blocks", { start_date: START });
  expect(b.status).toBe(201);
  const sess = (week: number, slot: string) => q("SELECT * FROM training_session WHERE week = ? AND slot = ?", week, slot)[0];
  return { id: b.body.id as string, sess };
}

beforeEach(() => {
  env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, TZ_DEFAULT: "America/New_York" };
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-22T17:00:00Z")); // Tue of week 2
});

describe("blocks", () => {
  it("requires auth", async () => {
    expect((await call("GET", "/api/training/current", undefined, "")).status).toBe(401);
    expect((await call("POST", "/api/training/blocks", { start_date: START }, "")).status).toBe(401);
  });
  it("creates 4 weeks + deload of sessions from an empty log; F45 weeks move the long run to Sunday", async () => {
    const { id, sess } = await setup();
    expect(q("SELECT COUNT(*) n FROM training_session")[0].n).toBe(35);
    expect(q("SELECT COUNT(*) n FROM training_set")[0].n).toBe(0);
    expect(sess(1, "LR").scheduled_date).toBe("2026-12-20");  // F45 week → Sunday
    expect(sess(4, "LR").scheduled_date).toBe("2027-01-09");  // own conditioning → Saturday
    const cur = await call("GET", "/api/training/current");
    expect(cur.body.block).toMatchObject({ id, start_date: START, end_date: "2027-01-17", today: { week: 2, day: 1 } });
    expect(cur.body.block.weeks.map((w: any) => w.rpe)).toEqual([7, 7.5, 8, 8.5, 6]);
    expect(cur.body.block.weeks.map((w: any) => w.conditioning)).toEqual(["f45", "f45", "f45", "own", "own"]);
  });
  it("needs a Monday and refuses overlapping blocks", async () => {
    expect((await call("POST", "/api/training/blocks", { start_date: "2026-12-15" })).status).toBe(400);
    await setup();
    expect((await call("POST", "/api/training/blocks", { start_date: "2027-01-11" })).status).toBe(409);
    expect((await call("POST", "/api/training/blocks", { start_date: "2027-01-18" })).status).toBe(201);
  });
  it("with no block, offers the program and next Monday", async () => {
    const r = await call("GET", "/api/training/current");
    expect(r.body.block).toBeNull(); expect(r.body.next_monday).toBe("2026-12-28"); expect(r.body.program.slots).toHaveLength(7);
  });
});

describe("logging sets", () => {
  it("stores kg canonically, keeps blanks as NULL, and upserts by set", async () => {
    const { sess } = await setup(); const s = sess(1, "LA");
    expect((await call("PUT", `/api/training/sessions/${s.id}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: 205, reps: 5, rpe: 7, done: true, unit: "lb" })).status).toBe(200);
    await call("PUT", `/api/training/sessions/${s.id}/sets`, { exercise_key: "rdl", kind: "work", set_index: 0, weight: null, reps: 8, done: true, unit: "lb" });
    await call("PUT", `/api/training/sessions/${s.id}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: 210, reps: 5, rpe: 7.5, done: true, unit: "lb" });
    const rows = q("SELECT exercise_key, weight_kg, reps, rpe FROM training_set ORDER BY exercise_key");
    expect(rows).toHaveLength(2);
    expect(rows[0].weight_kg).toBeCloseTo(210 * LB, 9); expect(rows[0].rpe).toBe(7.5);
    expect(rows[1]).toMatchObject({ exercise_key: "rdl", weight_kg: null, reps: 8 });
  });
  it("rejects exercises that are not in the session and out-of-range values", async () => {
    const { sess } = await setup(); const s = sess(1, "LA");
    const put = (b: any) => call("PUT", `/api/training/sessions/${s.id}/sets`, { kind: "work", set_index: 0, weight: 100, reps: 5, done: true, unit: "lb", ...b });
    expect((await put({ exercise_key: "bbrow" })).status).toBe(400);          // bench-day accessory
    expect((await put({ exercise_key: "main", kind: "work" })).status).toBe(400);
    expect((await put({ exercise_key: "rdl", reps: 500 })).status).toBe(400);
    expect((await put({ exercise_key: "rdl", rpe: 11 })).status).toBe(400);
    expect((await put({ exercise_key: "rdl", weight: 1200, unit: "lb" })).status).toBe(400);
    expect((await call("PUT", `/api/training/sessions/nope/sets`, {})).status).toBe(404);
  });
});

describe("session view", () => {
  it("week 1 never guesses a top set; week 2 suggests from the logged top set and back-offs follow today's actual top", async () => {
    const { sess } = await setup();
    const w1 = await call("GET", `/api/training/sessions/${sess(1, "LA").id}?unit=lb`);
    expect(w1.body.main.top.suggest).toMatchObject({ value: null, reason: "no_top_set" });
    expect(w1.body.main.backoff.value).toBeNull();
    expect(w1.body.main.warmups.map((x: any) => x.value)).toEqual([45, null, null]);
    expect(w1.body.finisher).toBeNull(); expect(w1.body.finisher_off).toBe("f45");
    await call("PUT", `/api/training/sessions/${sess(1, "LA").id}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: 205, reps: 5, rpe: 7, done: true, unit: "lb" });
    const s2 = sess(2, "LA").id;
    let w2 = await call("GET", `/api/training/sessions/${s2}?unit=lb`);
    expect(w2.body.main.top).toMatchObject({ reps: 5, rpe: 7.5, suggest: { value: 215, reason: "easy" }, last: { week: 1, value: 205, rpe: 7 } });
    expect(w2.body.main.backoff).toMatchObject({ sets: 3, reps: 5, value: 195, from_logged_top: false }); // 90% of 215 = 193.5 → 195
    expect(w2.body.main.warmups.map((x: any) => x.value)).toEqual([45, 130, 170]);
    await call("PUT", `/api/training/sessions/${s2}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: 225, reps: 5, rpe: 8, done: true, unit: "lb" });
    w2 = await call("GET", `/api/training/sessions/${s2}?unit=kg`);
    expect(w2.body.main.backoff).toMatchObject({ value: 92.5, from_logged_top: true }); // 225 lb = 102.1 kg × .9 = 91.9 → 92.5
    expect(w2.body.main.logged.top).toMatchObject({ value: 102.1, reps: 5, rpe: 8 });
  });
  it("low recovery caps the top set at RPE 7, cuts back-offs to 2 and drops the finisher", async () => {
    const { sess } = await setup(); const s = sess(4, "UA");
    env.DB.db.exec(`INSERT INTO whoop_cycle (id, start_at, local_date, synced_at) VALUES (1, '2027-01-04T04:00:00Z', '2027-01-05', 'x');
      INSERT INTO whoop_recovery (cycle_id, recovery_score, synced_at) VALUES (1, 38, 'x');`);
    let r = await call("GET", `/api/training/sessions/${s.id}`);
    expect(r.body).toMatchObject({ recovery: 38, low_recovery_suggested: true, finisher: { target: 6 } });
    await call("PATCH", `/api/training/sessions/${s.id}`, { low_recovery: true });
    r = await call("GET", `/api/training/sessions/${s.id}`);
    expect(r.body.main.top.rpe).toBe(7); expect(r.body.main.backoff.sets).toBe(2); expect(r.body.finisher).toBeNull();
  });
  it("deload is 60% of the best top set from weeks 1–4 and freezes once the deload week starts", async () => {
    const { sess } = await setup();
    const top = (w: number, lb: number) => call("PUT", `/api/training/sessions/${sess(w, "LB").id}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: lb, reps: 4, rpe: 8, done: true, unit: "lb" });
    await top(1, 265); await top(3, 295); await top(2, 285);
    let r = await call("GET", `/api/training/sessions/${sess(5, "LB").id}?unit=lb`);
    expect(r.body.main.deload).toMatchObject({ sets: 2, reps: 4, value: 175, from: { week: 3, value: 295 } }); // 177 → 175
    expect(q("SELECT deload_json FROM training_block")[0].deload_json).toBeNull();               // still week 2: live
    vi.setSystemTime(new Date("2027-01-12T15:00:00Z"));
    await call("GET", `/api/training/sessions/${sess(5, "LB").id}`);
    expect(q("SELECT deload_json FROM training_block")[0].deload_json).not.toBeNull();
    await top(4, 315);                                                                            // a late edit can't raise a frozen deload
    r = await call("GET", `/api/training/sessions/${sess(5, "LB").id}?unit=lb`);
    expect(r.body.main.deload.value).toBe(175);
  });
  it("matches WHOOP runs by day and sport and reports miles, pace and time over the zone-2 cap", async () => {
    const { sess } = await setup(); const s = sess(1, "EZ");
    const zones = JSON.stringify({ zone_zero_milli: 0, zone_one_milli: 120000, zone_two_milli: 1380000, zone_three_milli: 300000, zone_four_milli: 0, zone_five_milli: 0 });
    env.DB.db.prepare(`INSERT INTO whoop_workout (id, start_at, end_at, local_date, sport_name, strain, avg_hr, max_hr, distance_m, zones_json, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?, 'x')`)
      .run("w1", "2026-12-16T11:42:00Z", "2026-12-16T12:12:00Z", "2026-12-16", "running", 9.43, 141.2, 155, 4828.032, zones);
    env.DB.db.prepare(`INSERT INTO whoop_workout (id, start_at, end_at, local_date, sport_name, strain, synced_at) VALUES ('w2','2026-12-16T22:00:00Z','2026-12-16T23:00:00Z','2026-12-16','weightlifting', 8, 'x')`).run();
    const r = await call("GET", `/api/training/sessions/${s.id}`);
    expect(r.body.whoop).toMatchObject({ id: "w1", miles: 3, minutes: 30, pace_s_per_mi: 600, strain: 9.4, avg_hr: 141, zones: { over_cap_pct: 17 } });
    expect(r.body.run).toMatchObject({ planned_miles: 2.5 });
    const wk = await call("GET", `/api/training/blocks/${s.block_id}/weeks/1`);
    expect(wk.body.stats.miles).toBe(3);
  });
});

describe("moving sessions", () => {
  it("moves within the block, audits the move, and the day's macros follow", async () => {
    const { sess } = await setup(); const ub = sess(2, "UB");
    expect(ub.scheduled_date).toBe("2026-12-25");
    expect((await call("PATCH", `/api/training/sessions/${ub.id}`, { scheduled_date: "2026-12-23" })).status).toBe(200);
    expect(q("SELECT field, old_value, new_value, actor FROM correction")[0]).toMatchObject({ field: "scheduled_date", old_value: "2026-12-25", new_value: "2026-12-23", actor: "owner" });
    const sum = await call("GET", "/api/summary?from=2026-12-21&to=2026-12-27");
    const dt = Object.fromEntries(sum.body.days.map((d: any) => [d.date, d.day_type]));
    expect(dt).toMatchObject({ "2026-12-25": "rest", "2026-12-23": "training", "2026-12-21": "training" });
    expect((await call("PATCH", `/api/training/sessions/${ub.id}`, { scheduled_date: "2027-02-01" })).status).toBe(400);
    expect((await call("PATCH", `/api/training/sessions/${ub.id}`, { foo: 1 })).status).toBe(400);
  });
  it("a manual day override still wins over the schedule; skipped-only days are rest", async () => {
    const { sess } = await setup();
    await call("PUT", "/api/day-override/2026-12-21", { day_type: "rest" });
    await call("PATCH", `/api/training/sessions/${sess(2, "UA").id}`, { status: "skipped" });
    const dt = Object.fromEntries((await call("GET", "/api/summary?from=2026-12-21&to=2026-12-22")).body.days.map((d: any) => [d.date, d.day_type]));
    expect(dt).toEqual({ "2026-12-21": "rest", "2026-12-22": "rest" });
  });
  it("switching a week off F45 hides the class and moves the long run back to Saturday unless it was moved by hand", async () => {
    const { id, sess } = await setup();
    await call("PATCH", `/api/training/sessions/${sess(3, "LR").id}`, { scheduled_date: "2026-12-31" });
    await call("PUT", `/api/training/blocks/${id}/weeks/2`, { conditioning: "own" });
    await call("PUT", `/api/training/blocks/${id}/weeks/3`, { conditioning: "own" });
    expect(sess(2, "LR").scheduled_date).toBe("2026-12-26");
    expect(sess(3, "LR").scheduled_date).toBe("2026-12-31");
    const wk = await call("GET", `/api/training/blocks/${id}/weeks/2`);
    expect(wk.body.days.flatMap((d: any) => d.sessions.map((s: any) => s.slot))).not.toContain("F45");
    expect((await call("GET", `/api/training/sessions/${sess(2, "LA").id}`)).body.finisher).toMatchObject({ target: 10 });
  });
});

describe("changing exercises", () => {
  it("adds for one session, edits for the rest of the block, removes, renames as a swap, and undoes", async () => {
    const { sess } = await setup(); const s1 = sess(1, "LA"), s2 = sess(2, "LA");
    const ex = (s: any, b: any) => call("POST", `/api/training/sessions/${s.id}/exercises`, b);
    const keys = async (s: any) => (await call("GET", `/api/training/sessions/${s.id}`)).body.accessories.map((a: any) => a.name);
    const add = await ex(s1, { op: "add", scope: "session", data: { name: "Leg Extension", sets: 3, reps: "12", rpe: "8" } });
    expect(add.status).toBe(201);
    await ex(s1, { op: "edit", scope: "block", exercise_key: "rdl", data: { name: "Romanian Deadlift", sets: 4, reps: "8", rpe: "8" } });
    await ex(s1, { op: "remove", scope: "session", exercise_key: "lc" });
    expect(await keys(s1)).toEqual(["Romanian Deadlift", "Leg Press", "Leg Extension"]);
    expect(await keys(s2)).toEqual(["Romanian Deadlift", "Leg Press", "Lying Leg Curl"]);
    expect((await call("GET", `/api/training/sessions/${s2.id}`)).body.accessories[0].sets).toBe(4);
    const sw = await ex(s2, { op: "edit", scope: "block", exercise_key: "lp", data: { name: "Hack Squat", sets: 3, reps: "10", rpe: "8" } });
    expect(sw.body.change_ids).toHaveLength(2);
    expect(await keys(sess(3, "LA"))).toEqual(["Romanian Deadlift", "Lying Leg Curl", "Hack Squat"]);
    expect(await keys(s1)).toContain("Leg Press");                                         // earlier week untouched
    await call("POST", "/api/training/changes/revert", { ids: sw.body.change_ids });
    expect(await keys(sess(3, "LA"))).toEqual(["Romanian Deadlift", "Leg Press", "Lying Leg Curl"]);
    const added = (await call("GET", `/api/training/sessions/${s1.id}`)).body.accessories.find((a: any) => a.name === "Leg Extension");
    expect((await call("PUT", `/api/training/sessions/${s1.id}/sets`, { exercise_key: added.key, kind: "work", set_index: 0, weight: 90, reps: 12, done: true, unit: "lb" })).status).toBe(200);
    expect((await call("PUT", `/api/training/sessions/${s2.id}/sets`, { exercise_key: added.key, kind: "work", set_index: 0, weight: 90, reps: 12, done: true, unit: "lb" })).status).toBe(400);
  });
  it("validates input and can't touch the main lift or a run", async () => {
    const { sess } = await setup(); const s = sess(1, "LA");
    expect((await call("POST", `/api/training/sessions/${s.id}/exercises`, { op: "add", scope: "session", data: { name: "", sets: 3, reps: "8" } })).status).toBe(400);
    expect((await call("POST", `/api/training/sessions/${s.id}/exercises`, { op: "add", scope: "session", data: { name: "x", sets: 11, reps: "8" } })).status).toBe(400);
    expect((await call("POST", `/api/training/sessions/${s.id}/exercises`, { op: "remove", scope: "block", exercise_key: "main" })).status).toBe(404);
    expect((await call("POST", `/api/training/sessions/${sess(1, "EZ").id}/exercises`, { op: "add", scope: "session", data: { name: "x", sets: 3, reps: "8" } })).status).toBe(400);
  });
  it("deload accessories show 60% of the last logged load, 2 sets", async () => {
    const { sess } = await setup();
    await call("PUT", `/api/training/sessions/${sess(4, "LA").id}/sets`, { exercise_key: "rdl", kind: "work", set_index: 0, weight: 185, reps: 8, done: true, unit: "lb" });
    const r = await call("GET", `/api/training/sessions/${sess(5, "LA").id}?unit=lb`);
    expect(r.body.accessories[0]).toMatchObject({ key: "rdl", sets: 2, placeholder: 110, locked: true, last: { week: 4, value: 185 } }); // 111 → 110
  });
});

describe("events", () => {
  it("adds, lists, flags colliding sessions, and deletes only owner events", async () => {
    const { id } = await setup();
    const e = await call("POST", "/api/training/events", { title: "Christmas", start_date: "2026-12-25", kind: "holiday" });
    expect(e.status).toBe(201);
    expect((await call("POST", "/api/training/events", { title: "x", start_date: "2026-12-25", end_date: "2026-12-20", kind: "busy" })).status).toBe(400);
    expect((await call("POST", "/api/training/events", { title: "x", start_date: "2026-12-25", kind: "party" })).status).toBe(400);
    const wk = await call("GET", `/api/training/blocks/${id}/weeks/2`);
    expect(wk.body.collisions).toEqual([expect.objectContaining({ title: "Upper B · Incline + Back", date: "2026-12-25", events: ["Christmas"] })]);
    expect(wk.body.days[4].events[0]).toMatchObject({ title: "Christmas", kind: "holiday" });
    expect((await call("GET", "/api/training/events")).body.events).toHaveLength(1);
    env.DB.db.exec("INSERT INTO context_item (id, kind, title, start_date, source_id, created_at, updated_at) VALUES ('ai1','travel','AI note','2026-12-26','hybrid_ai','x','x')");
    expect((await call("DELETE", "/api/training/events/ai1")).status).toBe(404);
    expect((await call("DELETE", `/api/training/events/${e.body.id}`)).status).toBe(200);
  });
});

describe("summary and units", () => {
  it("summarises top sets, sessions done and the deload; the unit preference is saved", async () => {
    const { id, sess } = await setup();
    await call("PUT", `/api/training/sessions/${sess(1, "UA").id}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: 75, reps: 5, rpe: 7, done: true, unit: "kg" });
    await call("PATCH", `/api/training/sessions/${sess(1, "UA").id}`, { status: "done" });
    await call("PUT", "/api/training/unit", { unit: "kg" });
    const s = await call("GET", `/api/training/blocks/${id}/summary`);
    expect(s.body.unit).toBe("kg");
    expect(s.body.lifts.find((l: any) => l.lift === "bench").weeks[0]).toMatchObject({ value: 75, reps: 5, rpe: 7, target_rpe: 7 });
    expect(s.body.lifts.find((l: any) => l.lift === "bench").deload).toMatchObject({ value: 45, locked: false });
    expect(s.body.weeks[0]).toMatchObject({ done: 1, required: 6, miles: null });
    expect((await call("GET", "/api/export")).body.tables.training_set).toHaveLength(1);
  });
});

describe("weekly check-in", () => {
  it("summarises last week and this week, lift RPE vs target, changes, and collisions ahead", async () => {
    const { sess } = await setup(); const la = sess(1, "LA"), ua = sess(1, "UA");
    await call("PUT", `/api/training/sessions/${la.id}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: 225, reps: 5, rpe: 8, done: true, unit: "lb" });
    await call("PATCH", `/api/training/sessions/${la.id}`, { status: "done" });
    await call("PATCH", `/api/training/sessions/${ua.id}`, { status: "skipped" });
    await call("PATCH", `/api/training/sessions/${sess(2, "LB").id}`, { scheduled_date: "2026-12-23" });
    await call("POST", `/api/training/sessions/${la.id}/exercises`, { op: "add", scope: "block", data: { name: "Leg Extension", sets: 3, reps: "12", rpe: "8" } });
    await call("POST", "/api/training/events", { title: "NYE trip", start_date: "2026-12-31", end_date: "2027-01-01", kind: "travel" });
    const r = await call("GET", "/api/training/checkin");
    expect(r.status).toBe(200);
    expect(r.body.block).toMatchObject({ week: 2, phase: "training_week_2", block_review_due: false, next_week_rpe: 8 });
    const [w1, w2] = r.body.weeks;
    expect(w1).toMatchObject({ week: 1, required: 6, done: 1, skipped: 1, missed_unlogged: 4 });
    expect(w1.sessions.find((s: any) => s.title.startsWith("Lower A")).main.top_set).toMatchObject({ value: 225, reps: 5, rpe: 8, target_rpe: 7, rpe_vs_target: 1 });
    expect(w2.sessions.find((s: any) => s.title.startsWith("Lower B"))).toMatchObject({ moved: true, scheduled_date: "2026-12-23" });
    expect(r.body.lifts.find((l: any) => l.lift === "squat").weeks[0]).toMatchObject({ value: 225, rpe_vs_target: 1 });
    expect(r.body.exercise_changes_last_14_days[0]).toMatchObject({ op: "add", name: "Leg Extension", scope: "this and later weeks" });
    expect(r.body.next_3_weeks.collisions.map((x: any) => [x.date, x.events])).toEqual([["2026-12-31", ["NYE trip"]], ["2027-01-01", ["NYE trip"]]]);
    expect(r.body.events.owner_events[0].title).toBe("NYE trip");
    // Deload week → block review due.
    expect((await call("GET", "/api/training/checkin?date=2027-01-12")).body.block).toMatchObject({ phase: "deload", block_review_due: true });
  });
  it("works with no block", async () => {
    const r = await call("GET", "/api/training/checkin");
    expect(r.body.block).toBeNull(); expect(r.body.note).toMatch(/Train/);
  });
});

describe("supersets", () => {
  it("new blocks log the arm superset as two exercises with their own weights", async () => {
    const { sess } = await setup(); const ua = sess(1, "UA");
    const s = (await call("GET", `/api/training/sessions/${ua.id}`)).body;
    const arms = s.accessories.filter((a: any) => a.ss === "arms");
    expect(arms.map((a: any) => a.name)).toEqual(["EZ Curl", "Rope Pushdown"]);
    await call("PUT", `/api/training/sessions/${ua.id}/sets`, { exercise_key: "ezc", kind: "work", set_index: 0, weight: 60, reps: 12, done: true, unit: "lb" });
    await call("PUT", `/api/training/sessions/${ua.id}/sets`, { exercise_key: "rpd", kind: "work", set_index: 0, weight: 42.5, reps: 12, done: true, unit: "lb" });
    const after = (await call("GET", `/api/training/sessions/${ua.id}`)).body.accessories;
    expect(after.find((a: any) => a.key === "ezc").logged[0].value).toBe(60);
    expect(after.find((a: any) => a.key === "rpd").logged[0].value).toBe(42.5);
  });
  it("pairs exercises from the add/edit form, and unpairs", async () => {
    const { sess } = await setup(); const la = sess(1, "LA"), path = `/api/training/sessions/${la.id}`;
    const r = await call("POST", `${path}/exercises`, { op: "add", scope: "block", data: { name: "Leg Extension", sets: 3, reps: "12", rpe: "8", superset_with: "lc" } });
    expect(r.status).toBe(201); expect(r.body.change_ids).toHaveLength(2);   // the partner joins the group too
    const acc = (await call("GET", path)).body.accessories, x = acc.find((a: any) => a.name === "Leg Extension");
    expect(x.ss).toBe("ss_lc"); expect(acc.find((a: any) => a.key === "lc").ss).toBe("ss_lc");
    // Later weeks too (block scope).
    expect((await call("GET", `/api/training/sessions/${sess(3, "LA").id}`)).body.accessories.filter((a: any) => a.ss === "ss_lc")).toHaveLength(2);
    expect((await call("POST", `${path}/exercises`, { op: "add", scope: "session", data: { name: "Z", sets: 3, reps: "10", superset_with: "nope" } })).status).toBe(400);
    // Editing without touching the superset keeps it; null leaves it.
    await call("POST", `${path}/exercises`, { op: "edit", scope: "session", exercise_key: x.key, data: { name: "Leg Extension", sets: 4, reps: "12", rpe: "8" } });
    expect((await call("GET", path)).body.accessories.find((a: any) => a.key === x.key)).toMatchObject({ sets: 4, ss: "ss_lc" });
    await call("POST", `${path}/exercises`, { op: "edit", scope: "session", exercise_key: x.key, data: { name: "Leg Extension", sets: 4, reps: "12", rpe: "8", superset_with: null } });
    expect((await call("GET", path)).body.accessories.find((a: any) => a.key === x.key).ss).toBeNull();
    // Undo restores the pairing.
    await call("POST", "/api/training/changes/revert", { ids: r.body.change_ids });
    expect((await call("GET", `/api/training/sessions/${sess(3, "LA").id}`)).body.accessories.some((a: any) => a.ss)).toBe(false);
  });
  it("migration 0010 splits the old combined exercise in existing blocks, once, audited", async () => {
    const { readFileSync } = await import("node:fs");
    const { id } = await setup();
    const fixed = q("SELECT program_json FROM training_block WHERE id = ?", id)[0].program_json;
    const old = fixed.replace(/\{"key":"ezc".*?"ss":"arms"\},\{"key":"rpd".*?"ss":"arms"\}/, '{"key":"arms","name":"EZ Curl + Rope Pushdown (superset)","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true}');
    expect(old).not.toBe(fixed);
    env.DB.db.prepare("UPDATE training_block SET program_json = ? WHERE id = ?").run(old, id);
    // Owner had logged on the combined exercise and made it required for that session.
    const ua = q("SELECT id FROM training_session WHERE block_id = ? AND week = 1 AND slot = 'UA'", id)[0].id;
    env.DB.db.prepare("INSERT INTO training_set (id, session_id, exercise_key, exercise_name, kind, set_index, weight_kg, reps, done, created_at, updated_at) VALUES ('s1', ?, 'arms', 'EZ Curl + Rope Pushdown (superset)', 'work', 0, 11.34, 12, 1, 'x', 'x')").run(ua);
    env.DB.db.prepare(`INSERT INTO training_exercise_change (id, block_id, slot, scope, session_id, from_week, op, exercise_key, data_json, actor, created_at)
      VALUES ('c1', ?, 'UA', 'session', ?, 1, 'edit', 'arms', '{"name":"EZ Curl + Rope Pushdown (superset)","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":false}', 'owner', '2026-12-15T11:54:25.818Z')`).run(id, ua);
    const sql = readFileSync(new URL("../migrations/0010_supersets.sql", import.meta.url), "utf8");
    env.DB.db.exec(sql); env.DB.db.exec(sql);
    expect(q("SELECT program_json FROM training_block WHERE id = ?", id)[0].program_json).toBe(fixed);
    expect(q("SELECT actor, row_key FROM correction WHERE field = 'program_json'")).toEqual([{ actor: "migration_0010", row_key: id }]);
    expect(q("SELECT exercise_key, exercise_name FROM training_set WHERE id = 's1'")).toEqual([{ exercise_key: "ezc", exercise_name: "EZ Curl" }]);
    expect(q("SELECT field, old_value, new_value FROM correction WHERE row_key = 's1'")).toEqual([{ field: "exercise_key", old_value: "arms", new_value: "ezc" }]);
    const acc = (await call("GET", `/api/training/sessions/${ua}`)).body.accessories;
    expect(acc.filter((a: any) => a.ss === "arms").map((a: any) => [a.name, a.opt])).toEqual([["EZ Curl", false], ["Rope Pushdown", false]]);
    expect(acc.find((a: any) => a.key === "ezc").logged[0]).toMatchObject({ value: 25, reps: 12 });
    expect(q("SELECT exercise_key, COUNT(*) n FROM training_exercise_change WHERE exercise_key IN ('ezc','rpd') GROUP BY exercise_key")).toEqual([{ exercise_key: "ezc", n: 1 }, { exercise_key: "rpd", n: 1 }]);
  });
});
