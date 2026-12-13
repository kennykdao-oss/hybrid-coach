// Phase 5: Claude connector (OAuth 2.1 + MCP) and passkey-approved proposals. Synthetic data only.
import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { checkProposal } from "../src/analytics/safety";
import { localDate, addDays } from "../src/analytics/dates";
import { D1Shim } from "./d1shim";
import { SoftAuthenticator } from "./softauth";

const TOKEN = "t".repeat(40), ORIGIN = "http://localhost:8787", RP_ID = "localhost";
const CB = "https://claude.ai/api/mcp/auth_callback";
let env: any, key: SoftAuthenticator;
const today = () => localDate(new Date(), "America/New_York");
const b64u = (b: Buffer) => b.toString("base64url");

async function req(method: string, path: string, body?: unknown, h: Record<string, string> = {}) {
  const r = await app.request(path, { method, headers: { "Content-Type": "application/json", ...h }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, body: json, text, headers: r.headers };
}
const owner = { Authorization: "Bearer " + TOKEN };
async function form(path: string, data: Record<string, string>, h: Record<string, string> = {}) {
  const r = await app.request(path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...h }, body: new URLSearchParams(data).toString() }, env);
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
async function registerPasskey() {
  const code = (await req("POST", "/api/auth/setup-code", { label: "iPhone" }, owner)).body.code;
  const o = await req("POST", "/auth/register/options", { setup_code: code });
  await req("POST", "/auth/register/verify", { setup_code: code, challenge_id: o.body.challenge_id, response: key.register(o.body.options), label: "iPhone" });
}
async function seed() {
  const t = today();
  env.DB.db.prepare("INSERT OR REPLACE INTO user_profile (id, birth_date, height_cm, sex, created_at, updated_at) VALUES ('owner','1990-01-01',178,'male','x','x')").run();
  for (let i = 0; i < 14; i++) await req("POST", "/api/weight", { value: 172 - i * 0.1, unit: "lb", local_date: addDays(t, -i) }, owner);
  await req("POST", "/api/targets", { effective_from: t, training: { protein_g: 160, carbs_g: 280, fat_g: 75 }, rest: { protein_g: 160, carbs_g: 220, fat_g: 75 } }, owner);
}
/** Full connector sign-in as Claude would do it; returns tokens. */
async function connect() {
  const reg = await req("POST", "/oauth/register", { redirect_uris: [CB], client_name: "Claude", token_endpoint_auth_method: "none" });
  const verifier = b64u(randomBytes(32)), challenge = b64u(createHash("sha256").update(verifier).digest());
  const q = { response_type: "code", client_id: reg.body.client_id, redirect_uri: CB, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: ORIGIN + "/mcp", scope: "hybrid:read hybrid:propose" };
  const page = await req("GET", "/oauth/authorize?" + new URLSearchParams(q));
  expect(page.status).toBe(200);
  const o = await req("POST", "/oauth/authorize/options");
  const d = await req("POST", "/oauth/authorize/decision", { request: q, approve: true, challenge_id: o.body.challenge_id, response: key.login(o.body.options) });
  const back = new URL(d.body.redirect);
  expect(back.origin + back.pathname).toBe(CB); expect(back.searchParams.get("state")).toBe("xyz");
  const tok = await form("/oauth/token", { grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: CB, client_id: reg.body.client_id, code_verifier: verifier });
  expect(tok.status).toBe(200);
  return { client_id: reg.body.client_id as string, code: back.searchParams.get("code")!, verifier, ...tok.body };
}
let rpcId = 0;
const rpc = (at: string, method: string, params?: unknown) => req("POST", "/mcp", { jsonrpc: "2.0", id: ++rpcId, method, params }, { Authorization: "Bearer " + at, Accept: "application/json, text/event-stream" });
const call = async (at: string, name: string, args: unknown = {}) => (await rpc(at, "tools/call", { name, arguments: args })).body.result;
const targetsNow = async () => (await req("GET", "/api/targets", undefined, owner)).body.current;

beforeEach(async () => { env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, RP_ID, ORIGIN, TZ_DEFAULT: "America/New_York" }; key = new SoftAuthenticator(RP_ID, ORIGIN); await registerPasskey(); });

describe("safety check (analytics)", () => {
  const base = { weightKg: 78, bmrKcal: 1717, today: "2026-12-01" };
  it("passes reasonable targets and fails each floor", () => {
    expect(checkProposal({ ...base, training: { protein_g: 160, carbs_g: 300, fat_g: 75 }, rest: { protein_g: 160, carbs_g: 240, fat_g: 75 } }).ok).toBe(true);
    const r = checkProposal({ ...base, training: { protein_g: 100, carbs_g: 200, fat_g: 30 }, rest: { protein_g: 100, carbs_g: 150, fat_g: 30 } });
    expect(r.failures.map(f => f.rule)).toEqual(expect.arrayContaining(["calorie_floor", "fat_energy", "protein_min", "fat_min", "training_carbs"]));
  });
  it("refuses a second cut within 21 days", () => {
    const cur = { training: { protein_g: 160, carbs_g: 320, fat_g: 80 }, rest: { protein_g: 160, carbs_g: 260, fat_g: 80 } };
    const prop = { training: { protein_g: 160, carbs_g: 300, fat_g: 75 }, rest: { protein_g: 160, carbs_g: 240, fat_g: 75 } };
    expect(checkProposal({ ...base, ...prop, current: cur, lastApprovedCut: { decidedAt: "2026-11-20T10:00:00Z" } }).failures.map(f => f.rule)).toContain("repeated_cut");
    expect(checkProposal({ ...base, ...prop, current: cur, lastApprovedCut: { decidedAt: "2026-10-20T10:00:00Z" } }).ok).toBe(true);
  });
});

describe("OAuth", () => {
  it("publishes discovery metadata", async () => {
    const pr = await req("GET", "/.well-known/oauth-protected-resource");
    expect(pr.body).toMatchObject({ resource: ORIGIN + "/mcp", authorization_servers: [ORIGIN] });
    const as = await req("GET", "/.well-known/oauth-authorization-server");
    expect(as.body.code_challenge_methods_supported).toEqual(["S256"]);
  });
  it("registers only Claude redirect URIs", async () => {
    expect((await req("POST", "/oauth/register", { redirect_uris: ["https://evil.example/cb"] })).status).toBe(400);
    expect((await req("POST", "/oauth/register", { redirect_uris: ["https://claude.ai.evil.example/cb"] })).status).toBe(400);
    expect((await req("POST", "/oauth/register", { redirect_uris: [CB] })).status).toBe(201);
  });
  it("refuses consent without a valid passkey, unregistered redirects and missing PKCE", async () => {
    const reg = await req("POST", "/oauth/register", { redirect_uris: [CB] });
    const q = { response_type: "code", client_id: reg.body.client_id, redirect_uri: CB, code_challenge: "a".repeat(43), code_challenge_method: "S256" };
    expect((await req("GET", "/oauth/authorize?" + new URLSearchParams({ ...q, redirect_uri: "https://claude.ai/other" }))).status).toBe(400);
    expect((await req("GET", "/oauth/authorize?" + new URLSearchParams({ ...q, code_challenge_method: "plain" }))).status).toBe(400);
    const o = await req("POST", "/oauth/authorize/options");
    const other = new SoftAuthenticator(RP_ID, ORIGIN);   // a passkey HYBRID never registered
    expect((await req("POST", "/oauth/authorize/decision", { request: q, approve: true, challenge_id: o.body.challenge_id, response: other.login(o.body.options) })).status).toBe(401);
    expect((await req("POST", "/oauth/authorize/decision", { request: q, approve: true })).status).toBe(400);
    const deny = await req("POST", "/oauth/authorize/decision", { request: q, approve: false });
    expect(new URL(deny.body.redirect).searchParams.get("error")).toBe("access_denied");
  });
  it("enforces PKCE, single-use codes and refresh rotation with reuse detection", async () => {
    const c = await connect();
    expect((await form("/oauth/token", { grant_type: "authorization_code", code: c.code, redirect_uri: CB, client_id: c.client_id, code_verifier: c.verifier })).body.error).toBe("invalid_grant");
    expect((await rpc(c.access_token, "ping")).status).toBe(401);   // code replay revoked what it produced
    const c2 = await connect();
    const r1 = await form("/oauth/token", { grant_type: "refresh_token", refresh_token: c2.refresh_token, client_id: c2.client_id });
    expect(r1.status).toBe(200); expect(r1.body.refresh_token).not.toBe(c2.refresh_token);
    expect((await rpc(r1.body.access_token, "ping")).status).toBe(200);
    const reuse = await form("/oauth/token", { grant_type: "refresh_token", refresh_token: c2.refresh_token, client_id: c2.client_id });
    expect(reuse.body.error).toBe("invalid_grant");
    expect((await rpc(r1.body.access_token, "ping")).status).toBe(401);   // whole family revoked
  });
  it("rejects a wrong PKCE verifier", async () => {
    const reg = await req("POST", "/oauth/register", { redirect_uris: [CB] });
    const verifier = b64u(randomBytes(32)), q = { response_type: "code", client_id: reg.body.client_id, redirect_uri: CB,
      code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" };
    const o = await req("POST", "/oauth/authorize/options");
    const d = await req("POST", "/oauth/authorize/decision", { request: q, approve: true, challenge_id: o.body.challenge_id, response: key.login(o.body.options) });
    const code = new URL(d.body.redirect).searchParams.get("code")!;
    expect((await form("/oauth/token", { grant_type: "authorization_code", code, redirect_uri: CB, client_id: reg.body.client_id, code_verifier: b64u(randomBytes(32)) })).body.error).toBe("invalid_grant");
  });
});

describe("MCP", () => {
  it("requires a connector token, and connector tokens can't use the dashboard API", async () => {
    const r = await req("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(r.status).toBe(401); expect(r.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
    const c = await connect();
    for (const p of ["/api/home", "/api/export", "/api/proposals", "/api/targets"]) expect((await req("GET", p, undefined, { Authorization: "Bearer " + c.access_token })).status).toBe(401);
    expect((await req("POST", "/api/targets", { effective_from: today() }, { Authorization: "Bearer " + c.access_token })).status).toBe(401);
  });
  it("initializes, lists tools, and exposes no approve/delete/settings tool", async () => {
    await seed();
    const c = await connect();
    const init = await rpc(c.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect((await req("POST", "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, { Authorization: "Bearer " + c.access_token })).status).toBe(202);
    const names: string[] = (await rpc(c.access_token, "tools/list")).body.result.tools.map((t: any) => t.name);
    expect(names).toContain("get_overview"); expect(names).toContain("create_macro_proposal");
    expect(names.filter(n => /approve|delete|remove|setting|update_target|set_target|revoke/.test(n))).toEqual([]);
    for (const n of ["get_coaching_instructions", "get_overview", "get_daily_log", "get_weight_trend", "get_maintenance_estimate", "get_targets", "get_recovery", "get_training", "get_data_quality", "get_coaching_history"]) {
      const res = await call(c.access_token, n);
      expect(res.isError, n + ": " + JSON.stringify(res.content)).toBeFalsy();
    }
    expect((await call(c.access_token, "get_targets")).structuredContent.current).toBeTruthy();
  });
  it("proposals: unsafe refused; safe stays pending until passkey approval; reject changes nothing", async () => {
    await seed();
    const c = await connect(), before = await targetsNow();
    const unsafe = await call(c.access_token, "create_macro_proposal", { training: { protein_g: 160, carbs_g: 300, fat_g: 30 }, rest: { protein_g: 160, carbs_g: 240, fat_g: 30 }, rationale: "Testing a deliberately low-fat proposal for the safety check." });
    expect(unsafe.structuredContent.status).toBe("refused_by_safety_check");
    expect((await req("GET", "/api/proposals", undefined, owner)).body.proposals).toHaveLength(0);

    const good = { training: { protein_g: 160, carbs_g: 300, fat_g: 75 }, rest: { protein_g: 160, carbs_g: 240, fat_g: 75 }, rationale: "Training volume is up; add carbs on training days to support recovery." };
    const p = (await call(c.access_token, "create_macro_proposal", good)).structuredContent;
    expect(p.status).toBe("pending_owner_approval");
    expect(await targetsNow()).toEqual(before);

    // No bypass: the owner token, a missing assertion, or a challenge minted for another purpose can't approve.
    expect((await req("POST", `/api/proposals/${p.id}/approve`, {}, owner)).status).toBe(400);
    const loginCh = await req("POST", "/auth/login/options");
    expect((await req("POST", `/api/proposals/${p.id}/approve`, { challenge_id: loginCh.body.challenge_id, response: key.login(loginCh.body.options) }, owner)).status).toBe(400);
    expect((await rpc(c.access_token, "tools/call", { name: "approve_proposal", arguments: { id: p.id } })).body.error.code).toBe(-32602);
    expect(await targetsNow()).toEqual(before);

    const o = await req("POST", `/api/proposals/${p.id}/approve/options`, {}, owner);
    const ok = await req("POST", `/api/proposals/${p.id}/approve`, { challenge_id: o.body.challenge_id, response: key.login(o.body.options) }, owner);
    expect(ok.status).toBe(200);
    const v = (await req("GET", "/api/targets", undefined, owner)).body.history[0];
    expect(v.id).toBe(ok.body.target_version_id); expect(v.byType.training).toMatchObject({ carbs_g: 300 });
    expect(env.DB.db.prepare("SELECT origin, approval_id FROM target_version WHERE id = ?").get(ok.body.target_version_id)).toEqual({ origin: "approved_proposal", approval_id: p.id });
    expect((await req("POST", `/api/proposals/${p.id}/approve/options`, {}, owner)).status).toBe(409);

    const p2 = (await call(c.access_token, "create_macro_proposal", { ...good, rest: { protein_g: 165, carbs_g: 240, fat_g: 75 } })).structuredContent;
    const histBefore = (await req("GET", "/api/targets", undefined, owner)).body.history.length;
    expect((await req("POST", `/api/proposals/${p2.id}/reject`, { note: "not now" }, owner)).status).toBe(200);
    expect((await req("GET", "/api/targets", undefined, owner)).body.history.length).toBe(histBefore);
  });
  it("records notes, action items and check-ins; revoking the connector cuts access", async () => {
    await seed();
    const c = await connect();
    expect((await call(c.access_token, "save_coaching_summary", { summary: "Good week: protein on target 6/7 days, fiber still low." })).isError).toBeFalsy();
    expect((await call(c.access_token, "create_action_items", { items: [{ text: "Add a fruit at lunch for fiber" }] })).isError).toBeFalsy();
    expect((await call(c.access_token, "record_checkin", { energy: 4, sleep_quality: 3, notes: "felt good" })).isError).toBeFalsy();
    expect((await call(c.access_token, "record_checkin", { energy: 9 })).isError).toBe(true);
    const coach = (await req("GET", "/api/coach", undefined, owner)).body;
    expect(coach.action_items).toHaveLength(1); expect(coach.notes).toHaveLength(1); expect(coach.checkins).toHaveLength(1);
    const list = (await req("GET", "/api/connector", undefined, owner)).body;
    expect(list.clients).toHaveLength(1);
    await req("DELETE", `/api/connector/${list.clients[0].id}`, undefined, owner);
    expect((await rpc(c.access_token, "ping")).status).toBe(401);
  });
});
