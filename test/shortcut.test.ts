import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { app } from "../src/index";
import { parseShortcutBody, sampleDate } from "../src/shortcut";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40);
let env: any;
const req = (method: string, path: string, body?: string, token = TOKEN, json = false) =>
  app.request(path, { method, headers: { "Content-Type": json ? "application/json" : "text/plain", ...(token ? { Authorization: "Bearer " + token } : {}) }, body }, env);
const newDevice = async () => (await (await req("POST", "/api/devices", JSON.stringify({ name: "iPhone" }), TOKEN, true)).json() as any);
const day = (d: string, kcal = "2,450", extra = "") =>
  `kcal;${d}T00:00:00-05:00;${kcal};kcal\nprotein;${d}T00:00:00-05:00;165.4;g\ncarbs;${d}T00:00:00-05:00;250;g\nfat;${d}T00:00:00-05:00;80;g\nfiber;${d}T00:00:00-05:00;31;g\nwater;${d}T00:00:00-05:00;2.5;L\n${extra}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-30T20:00:00Z"));   // 3 pm in New York
  env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, TZ_DEFAULT: "America/New_York" };
});
afterEach(() => vi.useRealTimers());

describe("shortcut parser", () => {
  it("reads ISO, locale dates, thousands separators, comma decimals and converts units", () => {
    expect(sampleDate("2026-11-29T00:00:00-05:00", "America/New_York")).toBe("2026-11-29");
    expect(sampleDate("Nov 29, 2026 at 12:00 AM", "America/New_York")).toBe("2026-11-29");
    const { days, rejected } = parseShortcutBody([
      "Dietary Energy;2026-11-29;10,000;kJ", "protein;2026-11-29;64,5;g", "fiber;2026-11-29;500;mg",
      "water;2026-11-29;16;fl oz", "water;2026-11-29;500;mL", "fat;2026-11-29;2;oz",
      "carbs;2026-11-29;1,200.5 g;", "carbs;2026-11-29;10 g;g", "steps;2026-11-29;9000;count", "kcal;yesterday;2000;kcal", "garbage",
    ].join("\n"), "America/New_York");
    const d = days.get("2026-11-29")!;
    expect(d.kcal).toBeCloseTo(2390.1, 1); expect(d.protein_g).toBe(64.5); expect(d.fiber_g).toBe(0.5);
    expect(d.carbs_g).toBeCloseTo(1210.5, 1); expect(d.water_ml).toBeCloseTo(973.2, 1); expect(d.fat_g).toBeCloseTo(56.7, 1);
    expect(rejected).toHaveLength(3);
  });
});

describe("shortcut safety", () => {
  it("counts repeated identical lines once and refuses implausible totals", () => {
    const line = "kcal;2026-11-30T09:00:00-05:00;357.6 Cal;Cal";
    const { days, rejected } = parseShortcutBody(Array(65).fill(line).join("\n") + "\nprotein;2026-11-30;900;g", "America/New_York");
    expect(days.get("2026-11-30")).toEqual({ kcal: 357.6 });
    expect(rejected.some(r => r.startsWith("protein_g"))).toBe(true);
    expect(parseShortcutBody("kcal;2026-11-30;12000;kcal", "America/New_York").days.size).toBe(0);
  });
});

describe("/ingest/shortcut", () => {
  it("device tokens can only write; revoked tokens are refused", async () => {
    const dev = await newDevice();
    expect(dev.token).toMatch(/^hyb_[a-f0-9]{48}$/);
    expect((await req("GET", "/api/weight", undefined, dev.token)).status).toBe(401);
    expect((await req("GET", "/api/devices", undefined, dev.token)).status).toBe(401);
    expect((await req("POST", "/ingest/batch", "{}", dev.token, true)).status).toBe(401);
    expect((await req("POST", "/ingest/shortcut", day("2026-11-29"), "")).status).toBe(401);
    expect((await req("POST", "/ingest/shortcut", day("2026-11-29"), dev.token)).status).toBe(200);
    await req("DELETE", `/api/devices/${dev.id}`);
    expect((await req("POST", "/ingest/shortcut", day("2026-11-29"), dev.token)).status).toBe(401);
    const list = await (await req("GET", "/api/devices")).json() as any;
    expect(list.devices[0]).toMatchObject({ name: "iPhone" }); expect(list.devices[0].revoked_at).toBeTruthy();
    expect(JSON.stringify(list)).not.toContain(dev.token);
  });

  it("stores days with the right completeness, is idempotent, and records a summary", async () => {
    const dev = await newDevice();
    const body = day("2026-11-28", "300") + day("2026-11-29") + day("2026-11-30", "900") + "kcal;2026-10-01;2000;kcal\n";
    const r = await (await req("POST", "/ingest/shortcut", body, dev.token)).json() as any;
    expect(r).toMatchObject({ ok: true, days: 3 }); expect(r.result.inserted).toBe(3);
    const rows = env.DB.db.prepare("SELECT local_date, completeness, kcal, protein_g, water_ml FROM nutrition_day ORDER BY local_date").all();
    expect(rows).toEqual([
      { local_date: "2026-11-28", completeness: "partial", kcal: 300, protein_g: 165.4, water_ml: 2500 },
      { local_date: "2026-11-29", completeness: "complete", kcal: 2450, protein_g: 165.4, water_ml: 2500 },
      { local_date: "2026-11-30", completeness: "provisional", kcal: 900, protein_g: 165.4, water_ml: 2500 },
    ]);
    const again = await (await req("POST", "/ingest/shortcut", body, dev.token)).json() as any;
    expect(again.result.duplicate).toBe(true);
    // Later the same day: today's total grows → updated, not duplicated.
    const later = await (await req("POST", "/ingest/shortcut", day("2026-11-29") + day("2026-11-30", "1,800"), dev.token)).json() as any;
    expect(later.result).toMatchObject({ updated: 1, unchanged: 1 });
    expect(env.DB.db.prepare("SELECT kcal FROM nutrition_day WHERE local_date = '2026-11-30'").get().kcal).toBe(1800);
    const dv = env.DB.db.prepare("SELECT last_used_at, last_payload_summary FROM device_token").get();
    expect(dv.last_used_at).toBeTruthy(); expect(JSON.parse(dv.last_payload_summary).days).toHaveLength(2);
  });

  it("accepts the lines wrapped in JSON or a form field", async () => {
    const dev = await newDevice();
    const j = await (await app.request("/ingest/shortcut", { method: "POST", headers: { Authorization: "Bearer " + dev.token, "Content-Type": "application/json" }, body: JSON.stringify({ text: day("2026-11-29") }) }, env)).json() as any;
    expect(j.days).toBe(1);
    const f = await (await app.request("/ingest/shortcut", { method: "POST", headers: { Authorization: "Bearer " + dev.token, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ text: day("2026-11-28") }).toString() }, env)).json() as any;
    expect(f.days).toBe(1);
  });
  it("never overrides a manual entry", async () => {
    const dev = await newDevice();
    await req("POST", "/ingest/batch", JSON.stringify({ source: "manual", job: { file_name: "m", file_sha256: "c".repeat(64), chunk: 0, of: 1 },
      records: [{ type: "nutrition_day", external_id: "m:2026-11-29", local_date: "2026-11-29", completeness: "complete", source_ref: "m", kcal: 2000 }] }), TOKEN, true);
    await req("POST", "/ingest/shortcut", day("2026-11-29"), dev.token);
    expect(env.DB.db.prepare("SELECT kcal, primary_source_id FROM nutrition_day WHERE local_date = '2026-11-29'").get()).toEqual({ kcal: 2000, primary_source_id: "manual" });
  });
});
