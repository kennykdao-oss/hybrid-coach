// Browser-test server: the real Worker over an in-memory database of synthetic data. Never deployed, never touches real data.
import { createServer } from "node:http";
import { D1Shim } from "../../test/d1shim";
import { app } from "../../src/index";
import { createSetupCode, COOKIE } from "../../src/auth";
import { createProposal } from "../../src/proposals";
import { sha256 } from "../../src/util";
import * as A from "../../src/analytics";

export const NOW = "2026-12-24T14:00:00Z"; // Thursday 9 AM New York, week 2 of the block
const RealDate = Date;
/** The Worker sees a fixed "now"; new Date(x) is unchanged. */
class FixedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(FixedDate.now()); }
  static now() { return RealDate.parse(NOW); }
}

const TOKEN = "e2e-session-token-".padEnd(43, "x");
const KG = 0.45359237;
/** Plain gray test pictures (1x1 JPEG would be enough, but a real size shows layout). Never a real photo. */
export type SeedOpts = { photos?: Record<string, string>; targets?: boolean; block?: boolean; food?: boolean };

export async function start(port = 0) {
  (globalThis as any).Date = FixedDate;
  const env: any = { OWNER_TOKEN: "t".repeat(40), TZ_DEFAULT: "America/New_York", RP_NAME: "HYBRID", RP_ID: "localhost", TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
  const own = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.OWNER_TOKEN }, body: body ? JSON.stringify(body) : undefined }, env);
    const j = await r.json() as any; if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j)}`); return j;
  };
  const q = (sql: string, ...p: any[]) => env.DB.db.prepare(sql).all(...p) as any[];
  const run = (sql: string, ...p: any[]) => env.DB.db.prepare(sql).run(...p);

  async function reset(o: SeedOpts = {}) {
    env.DB = new D1Shim();
    const today = "2026-12-24", n = "2026-12-01T00:00:00Z";
    run("INSERT INTO auth_session (token_hash, credential_id, created_at, expires_at) VALUES (?, 'seed', ?, '2099-01-01T00:00:00Z')", await sha256(TOKEN), n);
    run("INSERT INTO user_profile (id, created_at, updated_at) VALUES ('owner', ?, ?)", n, n);
    await own("PUT", "/api/goal", { goal_weight_lb: 175 });
    await own("PUT", "/api/phase", { kind: "cut", start_date: "2026-12-01" });
    if (o.targets !== false) {
      run("INSERT INTO target_version (id, effective_from, origin, created_at, updated_at) VALUES ('tv1', '2026-12-01', 'manual', ?, ?)", n, n);
      run("INSERT INTO target_daytype (target_version_id, day_type, protein_g, carbs_g, fat_g, fiber_g, water_ml) VALUES ('tv1','training',170,252,68,30,3000),('tv1','rest',170,210,70,30,3000)");
    }
    for (let i = 60; i >= 0; i--) {
      const d = A.addDays(today, -i);
      if (i % 6 !== 5) run("INSERT INTO weight_measurement (id, local_date, kg, source_id, created_at, updated_at) VALUES (?, ?, ?, 'manual', ?, ?)", "w" + i, d, (182.4 + i * 0.09 + Math.sin(i) * 0.7 * (i ? 1 : 0)) * KG, n, n);
      if (o.food !== false && i <= 30 && i !== 4) run("INSERT INTO nutrition_day (local_date, kcal, protein_g, carbs_g, fat_g, fiber_g, water_ml, completeness, primary_source_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?, 'apple_health', ?, ?)",
        d, i ? 2180 + (i % 5) * 45 : 1450, i ? 176 + (i % 4) * 3 : 112, i ? 210 : 140, i ? 70 : 49, i ? 27 : 14, 2600, i === 0 ? "provisional" : i === 6 ? "partial" : "complete", n, n);
      run("INSERT INTO whoop_cycle (id, start_at, local_date, score_state, strain, step_count, synced_at) VALUES (?, ?, ?, 'SCORED', ?, ?, 'x')", 1000 - i, d + "T05:00:00Z", d, 9 + (i % 7), 8200 + (i % 9) * 300);
      run("INSERT INTO whoop_recovery (cycle_id, sleep_id, score_state, recovery_score, rhr, hrv_ms, synced_at) VALUES (?, ?, 'SCORED', ?, ?, ?, 'x')", 1000 - i, "s" + i, i ? 48 + (i * 7) % 40 : 66, 50 + (i % 4), 62 + (i % 11));
      run("INSERT INTO whoop_sleep (id, local_date, nap, score_state, light_ms, sws_ms, rem_ms, asleep_ms, need_ms, synced_at) VALUES (?, ?, 0, 'SCORED', 14000000, 5400000, 6200000, 25600000, 28800000, 'x')", "s" + i, d);
    }
    const workout = (id: string, d: string, sport: string, mins: number, strain: number, m: number | null, zones: string | null) =>
      run("INSERT INTO whoop_workout (id, start_at, end_at, local_date, sport_name, score_state, strain, avg_hr, max_hr, distance_m, zones_json, synced_at) VALUES (?,?,?,?,?, 'SCORED', ?, 138, 161, ?, ?, 'x')",
        id, d + "T22:00:00Z", new RealDate(RealDate.parse(d + "T22:00:00Z") + mins * 60000).toISOString(), d, sport, strain, m, zones);
    workout("wo1", "2026-12-21", "weightlifting", 62, 10.4, null, null);
    workout("wo2", "2026-12-22", "weightlifting", 58, 9.1, null, null);
    workout("wo3", "2026-12-23", "running", 34, 8.3, 4860, JSON.stringify({ zone_zero_milli: 60000, zone_one_milli: 500000, zone_two_milli: 1200000, zone_three_milli: 180000, zone_four_milli: 40000, zone_five_milli: 0 }));
    workout("wo4", "2026-12-23", "walking", 20, 2.1, 1500, null);
    if (o.block !== false) {
      await own("POST", "/api/training/blocks", { start_date: "2026-12-14" });
      const sess = (w: number, slot: string) => q("SELECT id FROM training_session WHERE week = ? AND slot = ?", w, slot)[0].id;
      for (const [slot, w, r, e] of [["LA", 315, 5, 7], ["UA", 225, 5, 7], ["LB", 365, 5, 7]] as const)
        await own("PUT", `/api/training/sessions/${sess(1, slot)}/sets`, { exercise_key: "main", kind: "top", set_index: 0, weight: w, reps: r, rpe: e, done: true, unit: "lb" });
      for (const s of ["LA", "UA", "EZ", "LB", "UB", "LR"]) await own("PATCH", `/api/training/sessions/${sess(1, s)}`, { status: "done" });
      for (const s of ["LA", "UA", "EZ"]) await own("PATCH", `/api/training/sessions/${sess(2, s)}`, { status: "done" });
      await own("POST", "/api/training/events", { title: "Christmas", start_date: "2026-12-25", end_date: null, kind: "holiday" });
    }
    if (o.targets !== false) await createProposal(env, { training: { protein_g: 170, carbs_g: 252, fat_g: 68, fiber_g: 30 }, rest: { protein_g: 170, carbs_g: 185, fat_g: 70, fiber_g: 30 },
      rationale: "Weight is falling slower than planned. Training days stay where they are; rest days come down a little.", is_formal_review: false } as any, { clientId: "seed", clientName: "Claude" }).then(r => { if (!r.stored) throw new Error("seed proposal refused: " + JSON.stringify(r.safety)); });
    for (const [k, b64] of Object.entries(o.photos ?? {})) run("INSERT INTO photo VALUES (?, ?, ?, ?, ?, 'n')", ...k.split("/"), b64.startsWith("UklG") ? "image/webp" : "image/jpeg", b64, "v-" + k.replace("/", "-"));
    run("INSERT INTO action_item (id, text, status, author, created_at, updated_at) VALUES ('a1','Log both weekend days','open','hybrid_ai',?,?),('a2','Add fruit at lunch for fiber','done','hybrid_ai',?,?)", n, n, n, n);
    run("INSERT INTO coaching_note (id, author, body, created_at) VALUES ('n1','hybrid_ai','Good week. Protein was on target six days out of seven.', ?)", "2026-12-20T16:00:00Z");
    run("INSERT INTO import_issue (id, source_id, source_ref, local_date, field, raw_value, issue, proposed_value, created_at) VALUES ('i1','workbook','C10','2026-01-04','protein_g','1700','typo_suspected','170',?),('i2','workbook','C11','2026-01-05','kcal','900','partial_day','partial',?)", n, n);
  }
  await reset();
  const hits: { method: string; path: string; body: string }[] = [];
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (req.url!.startsWith("/api") || req.url!.startsWith("/auth")) hits.push({ method: req.method!, path: req.url!, body: body.length < 4000 ? body.toString() : `[${body.length} bytes]` });
    try {
      const r = await app.request(`http://localhost:${(srv.address() as any).port}${req.url}`, { method: req.method, headers: req.headers as any, body: body.length ? body : undefined }, env);
      const h: Record<string, string | string[]> = Object.fromEntries(r.headers); const sc = r.headers.getSetCookie(); if (sc.length) h["set-cookie"] = sc;
      delete h["strict-transport-security"];
      res.writeHead(r.status, h).end(Buffer.from(await r.arrayBuffer()));
    } catch (e: any) { res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "server: " + e.stack })); }
  });
  await new Promise<void>(ok => srv.listen(port, "localhost", ok));
  env.ORIGIN = `http://localhost:${(srv.address() as any).port}`;
  return { url: env.ORIGIN as string, reset, hits, q, run, cookie: { name: COOKIE, value: TOKEN }, setupCode: async () => { const r: any = await createSetupCode(env, "e2e"); return r.code ?? r; }, close: () => srv.close() };
}
