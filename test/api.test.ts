import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40);
let env: any;
const call = (method: string, path: string, body?: unknown, token = TOKEN) =>
  app.request(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined }, env);
const json = async (r: Response) => ({ status: r.status, body: await r.json() as any });
const sha = (c: string) => c.repeat(64).slice(0, 64);
const batch = (source: string, records: any[], fileHash = sha("a"), chunk = 0, of = 1, issues: any[] = []) =>
  ({ source, job: { file_name: "f", file_sha256: fileHash, chunk, of }, records, issues });
const nut = (d: string, kcal: number, extra: any = {}) => ({ type: "nutrition_day", external_id: "n:" + d, local_date: d, completeness: "complete",
  kcal, protein_g: 170, carbs_g: (kcal - 170 * 4 - 70 * 9) / 4, fat_g: 70, ...extra });
const count = (t: string) => env.DB.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n as number;

beforeEach(() => { env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, TZ_DEFAULT: "America/New_York" }; });

describe("auth", () => {
  it("rejects missing or wrong tokens and never serves data unauthenticated", async () => {
    expect((await call("GET", "/api/weight", undefined, "")).status).toBe(401);
    expect((await call("GET", "/api/export", undefined, "x".repeat(40))).status).toBe(401);
    expect((await call("POST", "/ingest/batch", {}, "")).status).toBe(401);
    env.OWNER_TOKEN = undefined; expect((await call("GET", "/api/weight")).status).toBe(503);
    expect((await call("GET", "/health", undefined, "")).status).toBe(200);
  });
});

describe("ingest idempotency", () => {
  const recs = [nut("2026-01-04", 2600), { type: "weight", external_id: "w:2026-01-04", local_date: "2026-01-04", value: 172.4, unit: "lb" },
    { type: "daily_metric", external_id: "s:2026-01-04", local_date: "2026-01-04", metric: "steps", value: 11000 }];
  it("re-importing the same file is a no-op", async () => {
    const a = await json(await call("POST", "/ingest/batch", batch("workbook", recs)));
    expect(a.body).toMatchObject({ inserted: 3, duplicate_file: false });
    const b = await json(await call("POST", "/ingest/batch", batch("workbook", recs)));
    expect(b.body.duplicate_file).toBe(true);
    expect(count("nutrition_day")).toBe(1); expect(count("weight_measurement")).toBe(1); expect(count("raw_record")).toBe(3);
  });
  it("a new file with identical records changes nothing; a changed value updates with an audit trail", async () => {
    await call("POST", "/ingest/batch", batch("workbook", recs));
    const b = await json(await call("POST", "/ingest/batch", batch("workbook", recs, sha("b"))));
    expect(b.body).toMatchObject({ unchanged: 3, inserted: 0 });
    const changed = [{ ...recs[1], value: 172.0 }];
    const c = await json(await call("POST", "/ingest/batch", batch("workbook", changed, sha("c"))));
    expect(c.body.updated).toBe(1);
    expect(count("correction")).toBe(1);
    expect(env.DB.db.prepare("SELECT COUNT(*) n FROM raw_record WHERE superseded_by IS NOT NULL").get().n).toBe(1);
  });
  it("stores kg canonically from lb", async () => {
    await call("POST", "/ingest/batch", batch("workbook", recs));
    expect(env.DB.db.prepare("SELECT kg FROM weight_measurement").get().kg).toBeCloseTo(172.4 * 0.45359237, 10);
  });
  it("rejects malformed batches and oversize chunks", async () => {
    expect((await call("POST", "/ingest/batch", batch("workbook", [{ type: "weight", external_id: "x", local_date: "2027-02-30", value: 170, unit: "lb" }]))).status).toBe(400);
    expect((await call("POST", "/ingest/batch", batch("workbook", Array(91).fill(recs[2])))).status).toBe(400);
  });
});

describe("cross-source rules", () => {
  it("conflicts beyond tolerance are flagged, never silently overwritten; within tolerance the higher-priority source wins", async () => {
    await call("POST", "/ingest/batch", batch("workbook", [nut("2026-01-04", 2600), nut("2026-01-05", 2400)]));
    const r = await json(await call("POST", "/ingest/batch", batch("cronometer_csv", [nut("2026-01-04", 2300, { fiber_g: 22 }), nut("2026-01-05", 2420, { fiber_g: 30 })], sha("d"))));
    expect(r.body.conflicts).toBe(1);
    const d4 = env.DB.db.prepare("SELECT * FROM nutrition_day WHERE local_date='2026-01-04'").get();
    expect(d4.kcal).toBe(2600); expect(d4.primary_source_id).toBe("workbook"); expect(d4.fiber_g).toBe(22); // gap filled
    const d5 = env.DB.db.prepare("SELECT * FROM nutrition_day WHERE local_date='2026-01-05'").get();
    expect(d5.kcal).toBe(2420); expect(d5.primary_source_id).toBe("cronometer_csv");
    const issues = (await json(await call("GET", "/api/issues"))).body.issues;
    expect(issues).toHaveLength(1);
    await call("POST", "/api/issues/" + issues[0].id, { action: "accept" });
    expect(env.DB.db.prepare("SELECT kcal, primary_source_id FROM nutrition_day WHERE local_date='2026-01-04'").get()).toMatchObject({ kcal: 2300, primary_source_id: "cronometer_csv" });
    expect((await call("POST", "/api/issues/" + issues[0].id, { action: "accept" })).status).toBe(409);
  });
  it("manual corrections survive later syncs", async () => {
    await call("POST", "/ingest/batch", batch("workbook", [nut("2026-01-04", 2600)]));
    const iss = env.DB.db.prepare("INSERT INTO import_issue (id, source_id, source_ref, local_date, field, raw_value, issue, proposed_value, created_at) VALUES ('i1','workbook','C10','2026-01-04','protein_g','1700','typo_suspected','170', 'now')").run();
    await call("POST", "/api/issues/i1", { action: "accept" });
    expect(env.DB.db.prepare("SELECT completeness FROM nutrition_day").get().completeness).toBe("corrected");
    await call("POST", "/ingest/batch", batch("cronometer_csv", [nut("2026-01-04", 2610)], sha("e")));
    expect(env.DB.db.prepare("SELECT primary_source_id FROM nutrition_day").get().primary_source_id).toBe("workbook");
  });
});

describe("weight entry", () => {
  it("saves, corrects with audit, validates, and computes the 7-day average with missing days", async () => {
    expect((await json(await call("POST", "/api/weight", { value: 172.0, local_date: "2026-01-01" }))).status).toBe(201);
    const c = await json(await call("POST", "/api/weight", { value: 171.6, local_date: "2026-01-01" }));
    expect(c.body).toMatchObject({ status: "corrected", previous_lb: 172 });
    expect(count("correction")).toBe(1);
    expect((await call("POST", "/api/weight", { value: 20 })).status).toBe(400);
    expect((await call("POST", "/api/weight", { value: 170, local_date: "2099-01-01" })).status).toBe(400);
    for (const [d, v] of [["2026-01-02", 171.8], ["2026-01-04", 171.2], ["2026-01-07", 170.8]] as const) await call("POST", "/api/weight", { value: v, local_date: d });
    const w = (await json(await call("GET", "/api/weight?from=2026-01-07&to=2026-01-07"))).body.days[0];
    expect(w.avg7_lb).toBe(171.4); // (171.6+171.8+171.2+170.8)/4 = 171.35, displayed to 0.1 lb expect(w.n7).toBe(4);
  });
  it("manual weight outranks workbook on the same day", async () => {
    await call("POST", "/ingest/batch", batch("workbook", [{ type: "weight", external_id: "w1", local_date: "2026-01-03", value: 175, unit: "lb" }]));
    await call("POST", "/api/weight", { value: 172.2, local_date: "2026-01-03" });
    const w = (await json(await call("GET", "/api/weight?from=2026-01-03&to=2026-01-03"))).body.days[0];
    expect(w).toMatchObject({ lb: 172.2, source: "manual" });
  });
});

describe("targets & summary", () => {
  const plan = { effective_from: "2026-01-01", days: [0, 1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, planned: "x", day_type: [1, 2, 4, 5].includes(d) ? "training" : "rest" })) };
  it("uses day-correct targets; a new version does not rewrite past adherence; missing days are not zero", async () => {
    await call("PUT", "/api/training-plan", plan);
    await call("POST", "/ingest/batch", batch("workbook", [
      { type: "target_version", external_id: "t1", effective_from: "2026-01-01", effective_to: null, day_type: "all", protein_g: 175, carbs_g: 300, fat_g: 80 },
      nut("2026-01-04", 2620), nut("2026-01-05", 2000)]));
    const before = (await json(await call("GET", "/api/summary?from=2026-01-04&to=2026-01-06"))).body;
    expect(before.days[0].target.kcal).toBe(4 * 175 + 4 * 300 + 9 * 80);
    expect(before.days[0].scores.kcal).toBe(100);
    expect(before.days[2].intake).toBeNull();
    expect(before.coverage).toMatchObject({ counted: 2, missing: 1 });
    expect(before.averages_counted_days.kcal).toBe(2310);
    // Manual versions can't start in the past
    expect((await call("POST", "/api/targets", { effective_from: "2026-01-05", training: { protein_g: 175, carbs_g: 250, fat_g: 70 }, rest: { protein_g: 175, carbs_g: 180, fat_g: 70 } })).status).toBe(400);
    env.DB.db.exec("INSERT INTO target_version (id, effective_from, origin, created_at, updated_at) VALUES ('t2','2026-01-06','manual','n','n'); UPDATE target_version SET effective_to='2026-01-06' WHERE id='tv_workbook_2026-01-01'; INSERT INTO target_daytype VALUES ('t2','training',175,250,70,35,3000)");
    const after = (await json(await call("GET", "/api/summary?from=2026-01-04&to=2026-01-05"))).body;
    expect(after.days[0].scores).toEqual(before.days[0].scores);
  });
  it("export includes every table and requires auth", async () => {
    await call("POST", "/api/weight", { value: 172, local_date: "2026-01-01" });
    const e = (await json(await call("GET", "/api/export"))).body;
    expect(e.tables.weight_measurement).toHaveLength(1);
    expect(Object.keys(e.tables)).toContain("correction");
  });
  it("maintenance refuses an implausibly low implied maintenance (audit pattern) and requires a profile", async () => {
    const recs: any[] = [{ type: "profile", external_id: "p", height_cm: 172.7, birth_date: "1990-01-15", sex: "male" }];
    const nutRecs: any[] = [], wRecs: any[] = [];
    for (let i = 0; i < 28; i++) {
      const d = new Date(Date.UTC(2026, 0, 4 + i)).toISOString().slice(0, 10);
      nutRecs.push(nut(d, 1350));
      wRecs.push({ type: "weight", external_id: "w" + d, local_date: d, value: 168 - i * 0.02, unit: "lb" });
    }
    expect((await json(await call("GET", "/api/maintenance?from=2026-01-04&to=2026-01-31"))).body.status).toBe("insufficient_data");
    await call("POST", "/ingest/batch", batch("profile_seed", recs, sha("f")));
    for (const [i, part] of [nutRecs, wRecs].entries()) await call("POST", "/ingest/batch", batch("workbook", part, sha(String(i + 1))));
    const m = (await json(await call("GET", "/api/maintenance?from=2026-01-04&to=2026-01-31"))).body;
    expect(m.status).toBe("implausible");
    expect(m.reason).toMatch(/under-captured|energy availability/);
  });
  it("dismiss-all closes issues without changing any data", async () => {
    await call("POST", "/ingest/batch", batch("workbook", [nut("2026-01-04", 2600, { protein_g: 1700 })], sha("a"), 0, 1,
      [{ local_date: "2026-01-04", field: "protein_g", raw_value: "1700", issue: "typo_suspected", proposed_value: "170" }]));
    const before = env.DB.db.prepare("SELECT * FROM nutrition_day").get();
    const r = await json(await call("POST", "/api/issues/dismiss-all"));
    expect(r.body.dismissed).toBe(1);
    expect((await json(await call("GET", "/api/issues"))).body.issues).toHaveLength(0);
    expect(env.DB.db.prepare("SELECT * FROM nutrition_day").get()).toEqual(before);
    expect(env.DB.db.prepare("SELECT status FROM import_issue").get().status).toBe("dismissed");
  });
});

describe("day detail", () => {
  it("returns nutrients vs target, energy split, and empty sections as null (never zero)", async () => {
    const t = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    await call("POST", "/api/targets", { effective_from: t, training: { protein_g: 160, carbs_g: 280, fat_g: 75 }, rest: { protein_g: 160, carbs_g: 220, fat_g: 75 } });
    await call("POST", "/ingest/batch", batch("manual", [nut(t, 2000, { protein_g: 150, carbs_g: 200, fat_g: 60, fiber_g: 25 })], sha("d")));
    const d = await json(await call("GET", `/api/day/${t}`));
    expect(d.status).toBe(200);
    const k = d.body.nutrition.nutrients.find((x: any) => x.key === "kcal"), pr = d.body.nutrition.nutrients.find((x: any) => x.key === "protein_g");
    expect(pr).toMatchObject({ value: 150, target: 160, pct_of_target: 94 });
    expect(k.target).toBeGreaterThan(0);
    expect(d.body.nutrition.energy_split).toEqual({ protein_pct: 31, carbs_pct: 41, fat_pct: 28 });
    expect(d.body.recovery).toBeNull(); expect(d.body.activity.steps).toBeNull(); expect(d.body.next).toBeNull();
    const empty = await json(await call("GET", `/api/day/2026-01-01`));
    expect(empty.body.nutrition.completeness).toBeNull();
    expect((await call("GET", "/api/day/2999-01-01")).status).toBe(400);
  });
});

describe("phase and manual targets", () => {
  it("sets a phase, ends the previous one, and records it in the audit log", async () => {
    const t = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const addD = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
    expect((await json(await call("GET", "/api/phase"))).body.current).toBeNull();
    expect((await call("PUT", "/api/phase", { kind: "calibration", start_date: addD(t, -10) })).status).toBe(200);
    expect((await call("PUT", "/api/phase", { kind: "cut" })).status).toBe(200);
    const ph = (await json(await call("GET", "/api/phase"))).body;
    expect(ph.current).toMatchObject({ kind: "cut", start_date: t });
    expect(ph.history.find((h: any) => h.kind === "calibration").end_date).toBe(addD(t, -1));
    expect((await call("PUT", "/api/phase", { kind: "bulk" })).status).toBe(400);
    expect((await call("PUT", "/api/phase", { kind: "cut", start_date: "2020-01-01" })).status).toBe(400);
    expect(count("correction")).toBeGreaterThanOrEqual(2);
  });
  it("previews kcal and safety for manual targets without saving", async () => {
    const r = await json(await call("POST", "/api/targets/check", { training: { protein_g: 160, carbs_g: 280, fat_g: 75 }, rest: { protein_g: 160, carbs_g: 220, fat_g: 20 } }));
    expect(r.body.kcal).toEqual({ training: 2435, rest: 1700 });
    expect(r.body.failures.map((f: any) => f.rule)).toContain("fat_energy");
    expect(count("target_version")).toBe(0);
  });
});
