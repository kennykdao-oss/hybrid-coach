import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { decrypt, encrypt } from "../src/crypto";
import { cycleDay, localDateFromOffset, sync, WHOOP } from "../src/whoop";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40), KEY = Buffer.from(new Uint8Array(32).map((_, i) => i * 7 + 3)).toString("base64");
let env: any, calls: { url: string; body?: string; auth?: string }[] = [];
const req = async (method: string, path: string, body?: unknown, auth = true) => {
  const r = await app.request(path, { method, headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + TOKEN } : {}) }, body: body ? JSON.stringify(body) : undefined }, env);
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, body: json, text };
};
const row = () => env.DB.db.prepare("SELECT * FROM integration WHERE provider='whoop'").get();

// ---- fake WHOOP (shapes from developer.whoop.com v2 docs) ----
type Fake = { tokens: number; refreshFail?: number; apiStatus?: number[]; pages: Record<string, any[][]> };
let fake: Fake;
const cycle = (id: number, start: string, scored = true) => ({ id, user_id: 1, created_at: start, updated_at: start, start, end: null, timezone_offset: "-05:00",
  score_state: scored ? "SCORED" : "PENDING_SCORE", ...(scored ? { score: { strain: 12.5, kilojoule: 9000, average_heart_rate: 70, max_heart_rate: 160 } } : {}), step_count: 11000 });
const recovery = (cycle_id: number, score: number) => ({ cycle_id, sleep_id: "s" + cycle_id, user_id: 1, created_at: "", updated_at: "", score_state: "SCORED",
  score: { user_calibrating: false, recovery_score: score, resting_heart_rate: 50, hrv_rmssd_milli: 60.5, spo2_percentage: 96, skin_temp_celsius: 33.5 } });
const sleep = (id: string, cycle_id: number, end: string) => ({ id, cycle_id, user_id: 1, start: end, end, timezone_offset: "-05:00", nap: false, score_state: "SCORED",
  score: { stage_summary: { total_in_bed_time_milli: 28_800_000, total_awake_time_milli: 1_800_000, total_light_sleep_time_milli: 14_400_000, total_slow_wave_sleep_time_milli: 5_400_000,
    total_rem_sleep_time_milli: 5_400_000 }, sleep_needed: { baseline_milli: 27_000_000, need_from_sleep_debt_milli: 600_000, need_from_recent_strain_milli: 300_000, need_from_recent_nap_milli: 0 },
    respiratory_rate: 15, sleep_performance_percentage: 88, sleep_consistency_percentage: 80, sleep_efficiency_percentage: 92 } });
const workout = (id: string, start: string) => ({ id, start, end: start, timezone_offset: "-05:00", sport_name: "weightlifting", sport_id: 45, score_state: "SCORED",
  score: { strain: 9.1, average_heart_rate: 120, max_heart_rate: 165, kilojoule: 1500, percent_recorded: 100, distance_meter: null, altitude_gain_meter: null,
    zone_durations: { zone_zero_milli: 0, zone_one_milli: 1, zone_two_milli: 2, zone_three_milli: 3, zone_four_milli: 4, zone_five_milli: 5 } } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function fakeFetch(input: any, init: any = {}) {
  const url = String(input), body = init.body ? String(init.body) : undefined, auth = init.headers?.Authorization;
  calls.push({ url, body, auth });
  if (url === WHOOP.tokenUrl) {
    const p = new URLSearchParams(body);
    if (p.get("grant_type") === "refresh_token" && fake.refreshFail) return Promise.resolve(json({ error: "invalid_grant" }, fake.refreshFail));
    fake.tokens++;
    return Promise.resolve(json({ access_token: "at" + fake.tokens, refresh_token: "rt" + fake.tokens, expires_in: 3600, scope: WHOOP.scopes, token_type: "bearer" }));
  }
  if (fake.apiStatus?.length) { const s = fake.apiStatus.shift()!; if (s !== 200) return Promise.resolve(new Response("", { status: s })); }
  const u = new URL(url), path = u.pathname.replace("/developer/v2", "");
  if (path === "/user/profile/basic") return Promise.resolve(json({ user_id: 42, email: "x@y.z", first_name: "A", last_name: "B" }));
  const pages = fake.pages[path] ?? [[]], i = +(u.searchParams.get("nextToken") ?? 0);
  return Promise.resolve(json({ records: pages[i] ?? [], next_token: i + 1 < pages.length ? String(i + 1) : null }));
}

async function connect() {
  await req("PUT", "/api/whoop/app", { client_id: "client-123456", client_secret: "super-secret-value" });
  const { body } = await req("POST", "/api/whoop/connect");
  const state = new URL(body.url).searchParams.get("state")!;
  const cb = await req("GET", `/oauth/whoop/callback?code=abc&state=${encodeURIComponent(state)}`, undefined, false);
  return { url: body.url as string, state, cb };
}

beforeEach(() => {
  env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, TOKEN_ENCRYPTION_KEY: KEY, ORIGIN: "https://hybrid.example.dev", RP_ID: "hybrid.example.dev", TZ_DEFAULT: "America/New_York" };
  calls = []; fake = { tokens: 0, pages: {} };
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => vi.unstubAllGlobals());

describe("crypto", () => {
  it("round-trips and binds ciphertext to its purpose", async () => {
    const c = await encrypt(KEY, "hello", "whoop:access");
    expect(c).not.toContain("hello");
    expect(await decrypt(KEY, c, "whoop:access")).toBe("hello");
    await expect(decrypt(KEY, c, "whoop:refresh")).rejects.toThrow();
    await expect(encrypt(undefined, "x", "p")).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
  });
});

describe("dates", () => {
  it("uses each record's own timezone offset (travel-safe)", () => {
    expect(localDateFromOffset("2027-02-10T03:30:00.000Z", "-05:00")).toBe("2027-02-09");
    expect(localDateFromOffset("2027-02-10T03:30:00.000Z", "+09:00")).toBe("2027-02-10");
    expect(cycleDay("2026-11-29T04:00:00.000Z", "-05:00")).toBe("2026-11-29");   // fell asleep 23:00 Nov 28 → awake day Nov 29
    expect(cycleDay("2026-11-29T06:30:00.000Z", "-05:00")).toBe("2026-11-29");   // fell asleep 01:30 Nov 29 → same awake day
  });
});

describe("OAuth", () => {
  it("stores the client secret encrypted and builds a correct authorization URL", async () => {
    await req("PUT", "/api/whoop/app", { client_id: "client-123456", client_secret: "super-secret-value" });
    expect(row().client_secret_enc).not.toContain("super-secret");
    const { body } = await req("POST", "/api/whoop/connect");
    const u = new URL(body.url);
    expect(u.origin + u.pathname).toBe(WHOOP.authUrl);
    expect(u.searchParams.get("redirect_uri")).toBe("https://hybrid.example.dev/oauth/whoop/callback");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("scope")).toContain("offline");
    expect(u.searchParams.get("state")!.length).toBeGreaterThanOrEqual(8);
  });
  it("callback exchanges the code (form-encoded), encrypts tokens, and hops back to the app", async () => {
    const { cb } = await connect();
    expect(cb.status).toBe(200);
    expect(cb.text).toContain('http-equiv="refresh"');
    const tok = calls.find(c => c.url === WHOOP.tokenUrl)!;
    const p = new URLSearchParams(tok.body);
    expect(p.get("grant_type")).toBe("authorization_code");
    expect(p.get("redirect_uri")).toBe("https://hybrid.example.dev/oauth/whoop/callback");
    const r = row();
    expect(r.status).toBe("connected");
    expect(r.external_user_id).toBe("42");
    expect(r.access_token_enc).not.toContain("at1");
    expect(await decrypt(KEY, r.refresh_token_enc, "whoop:refresh")).toBe("rt1");
  });
  it("rejects unknown or reused state", async () => {
    const { state } = await connect();
    await req("PUT", "/api/whoop/app", { client_id: "client-123456", client_secret: "super-secret-value" });   // resets to configured
    await req("GET", `/oauth/whoop/callback?code=abc&state=${encodeURIComponent(state)}`, undefined, false);
    expect(row().status).toBe("configured");
    await req("GET", "/oauth/whoop/callback?code=abc&state=forgedforged", undefined, false);
    expect(row().status).toBe("configured");
  });
  it("status needs auth; the callback is public but reveals nothing", async () => {
    expect((await req("GET", "/api/whoop/status", undefined, false)).status).toBe(401);
    const cb = await req("GET", "/oauth/whoop/callback?error=access_denied", undefined, false);
    expect(cb.text).not.toMatch(/token|secret/i);
  });
});

describe("sync", () => {
  beforeEach(() => {
    fake.pages = {
      "/cycle": [[cycle(1, "2026-11-28T11:00:00.000Z"), cycle(2, "2026-11-29T11:30:00.000Z")], [cycle(3, "2026-11-30T03:00:00.000Z", false)]],
      "/recovery": [[recovery(1, 55), recovery(2, 71)]],
      "/activity/sleep": [[sleep("s1", 1, "2026-11-28T11:00:00.000Z"), sleep("s2", 2, "2026-11-29T11:30:00.000Z")]],
      "/activity/workout": [[workout("w1", "2026-11-28T22:00:00.000Z")]],
    };
  });
  it("pages through all four collections and stores records idempotently", async () => {
    await connect();
    const r = await sync(env, "recent");
    expect(r).toMatchObject({ done: true, pages: 5, records: 8 });
    await sync(env, "recent");
    const c = env.DB.db.prepare("SELECT COUNT(*) n FROM whoop_cycle").get().n;
    expect(c).toBe(3);
    const unscored = env.DB.db.prepare("SELECT * FROM whoop_cycle WHERE id = 3").get();
    expect(unscored).toMatchObject({ score_state: "PENDING_SCORE", strain: null, local_date: "2026-11-30" });   // onset 22:00 ET Nov 29 → the awake day is Nov 30
    const s = env.DB.db.prepare("SELECT * FROM whoop_sleep WHERE id='s1'").get();
    expect(s.asleep_ms).toBe(25_200_000); expect(s.need_ms).toBe(27_900_000);
    expect(env.DB.db.prepare("SELECT status FROM sync_run ORDER BY started_at DESC").get().status).toBe("ok");
  });
  it("refreshes an expired token and keeps the rotated refresh token", async () => {
    await connect();
    env.DB.db.exec("UPDATE integration SET expires_at = '2000-01-01T00:00:00Z'");
    await sync(env, "recent");
    const refresh = calls.filter(c => c.url === WHOOP.tokenUrl && new URLSearchParams(c.body).get("grant_type") === "refresh_token");
    expect(refresh).toHaveLength(1);
    expect(new URLSearchParams(refresh[0]!.body).get("refresh_token")).toBe("rt1");
    expect(await decrypt(KEY, row().refresh_token_enc, "whoop:refresh")).toBe("rt2");
    expect(calls.filter(c => c.url.includes("/cycle")).every(c => c.auth === "Bearer at2")).toBe(true);
  });
  it("retries once after a 401 with a refreshed token", async () => {
    await connect();
    fake.apiStatus = [401];
    const r = await sync(env, "recent");
    expect(r.error).toBeUndefined();
    expect(row().status).toBe("connected");
  });
  it("marks the connection as needing attention when the refresh token is revoked", async () => {
    await connect();
    env.DB.db.exec("UPDATE integration SET expires_at = '2000-01-01T00:00:00Z'");
    fake.refreshFail = 400;
    const r = await sync(env, "recent");
    expect(r.error).toBeTruthy();
    expect(row()).toMatchObject({ status: "action_needed" });
    expect((await sync(env, "recent")).pages).toBe(0);
  });
  it("a WHOOP outage during refresh does not disconnect", async () => {
    await connect();
    env.DB.db.exec("UPDATE integration SET expires_at = '2000-01-01T00:00:00Z'");
    fake.refreshFail = 503;
    await sync(env, "recent");
    expect(row().status).toBe("connected");
  });
  it("rate limits are recorded and the connection stays healthy", async () => {
    await connect();
    fake.apiStatus = [429];
    const r = await sync(env, "recent");
    expect(r.error).toMatch(/rate limit/);
    expect(row().status).toBe("connected");
    expect(env.DB.db.prepare("SELECT status FROM sync_run ORDER BY started_at DESC").get().status).toBe("rate_limited");
  });
  it("backfill resumes across runs within a page budget", async () => {
    fake.pages["/cycle"] = Array.from({ length: 7 }, (_, p) => Array.from({ length: 25 }, (_, k) => cycle(p * 25 + k + 10, new Date(Date.UTC(2025, 0, 1) + (p * 25 + k) * 864e5).toISOString())));
    await connect();
    let runs = 0, r;
    do { r = await sync(env, "backfill", 3); runs++; } while (!r.done && runs < 10);
    expect(r.done).toBe(true);
    expect(runs).toBe(4);                                       // 7 cycle pages + 3 others = 10 pages at 3 per run
    expect(env.DB.db.prepare("SELECT COUNT(*) n FROM whoop_cycle").get().n).toBe(175);
    expect(row().backfill_done).toBe(1);
    expect((await sync(env, "backfill", 3)).pages).toBe(0);
  });
  it("feeds recovery and sleep into the Today data", async () => {
    await connect();
    vi.setSystemTime(new Date("2026-11-30T15:00:00Z"));
    await sync(env, "recent");
    const h = (await req("GET", "/api/home")).body;
    expect(h.recovery.latest).toMatchObject({ date: "2026-11-29", score: 71 });
    expect(h.recovery.avg7.score).toBe(63);
    expect(h.recovery.avg7.sleep_h).toBe(7);
    const d28 = h.logbook.find((x: any) => x.date === "2026-11-28");
    expect(d28).toMatchObject({ recovery: 55, sleep_hours: 7, strain: 12.5, workouts: [{ sport: "weightlifting", strain: 9.1 }] });
    vi.useRealTimers();
  });
});
