import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import { app } from "../src/index";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40), ORIGIN = "http://localhost:8787", RP_ID = "localhost";
const b64u = (b: Uint8Array | Buffer) => isoBase64URL.fromBuffer(new Uint8Array(b));

/** Software passkey: a real P-256 key producing WebAuthn "none" attestations and ES256 assertions. */
class SoftAuthenticator {
  key = generateKeyPairSync("ec", { namedCurve: "P-256" });
  credId = randomBytes(16); counter = 0;
  constructor(public rpId = RP_ID, public origin = ORIGIN) {}
  private cose() {
    const jwk = this.key.publicKey.export({ format: "jwk" }) as any;
    return isoCBOR.encode(new Map<number, any>([[1, 2], [3, -7], [-1, 1], [-2, isoBase64URL.toBuffer(jwk.x)], [-3, isoBase64URL.toBuffer(jwk.y)]]));
  }
  private authData(attested: boolean, rpId = this.rpId) {
    const cnt = Buffer.alloc(4); cnt.writeUInt32BE(this.counter);
    const parts: Buffer[] = [createHash("sha256").update(rpId).digest(), Buffer.from([0x01 | 0x04 | (attested ? 0x40 : 0)]), cnt];
    if (attested) { const len = Buffer.alloc(2); len.writeUInt16BE(this.credId.length); parts.push(Buffer.alloc(16), len, this.credId, Buffer.from(this.cose())); }
    return Buffer.concat(parts);
  }
  register(o: any) {
    const cd = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: o.challenge, origin: this.origin, crossOrigin: false }));
    const att = isoCBOR.encode(new Map<string, any>([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(this.authData(true))]]));
    return { id: b64u(this.credId), rawId: b64u(this.credId), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), attestationObject: b64u(att), transports: ["internal"] } };
  }
  login(o: any, opts: { origin?: string; tamper?: boolean } = {}) {
    this.counter++;
    const ad = this.authData(false);
    const cd = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: o.challenge, origin: opts.origin ?? this.origin, crossOrigin: false }));
    let sig = createSign("SHA256").update(Buffer.concat([ad, createHash("sha256").update(cd).digest()])).sign(this.key.privateKey);
    if (opts.tamper) { sig = Buffer.from(sig); sig[sig.length - 1] = (sig[sig.length - 1] ?? 0) ^ 0xff; }
    return { id: b64u(this.credId), rawId: b64u(this.credId), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(sig), userHandle: b64u(Buffer.from("hybrid-owner")) } };
  }
}

let env: any, cookie = "";
const req = async (method: string, path: string, body?: unknown, h: Record<string, string> = {}) => {
  const r = await app.request(path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...h }, body: body ? JSON.stringify(body) : undefined }, env);
  const sc = r.headers.get("Set-Cookie"); if (sc) { const m = sc.match(/__Host-hybrid=([^;]*)/); cookie = m && m[1] ? `__Host-hybrid=${m[1]}` : ""; }
  return { status: r.status, body: await r.json().catch(() => null) as any, headers: r.headers };
};
const bearer = { Authorization: "Bearer " + TOKEN };
async function setupCode() { return (await req("POST", "/api/auth/setup-code", { label: "iPhone" }, bearer)).body.code as string; }
async function register(a: SoftAuthenticator, code: string) {
  const o = await req("POST", "/auth/register/options", { setup_code: code });
  if (o.status !== 200) return o;
  return req("POST", "/auth/register/verify", { setup_code: code, challenge_id: o.body.challenge_id, response: a.register(o.body.options), label: "iPhone" });
}
async function login(a: SoftAuthenticator, opts?: { origin?: string; tamper?: boolean }) {
  const o = await req("POST", "/auth/login/options");
  return { o, v: await req("POST", "/auth/login/verify", { challenge_id: o.body.challenge_id, response: a.login(o.body.options, opts) }) };
}

beforeEach(() => { env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, RP_ID, ORIGIN, TZ_DEFAULT: "America/New_York" }; cookie = ""; });

describe("passkey setup", () => {
  it("requires a valid one-time setup code; the link uses a fragment so the code never reaches server logs", async () => {
    expect((await req("POST", "/auth/register/options", { setup_code: "nope" })).status).toBe(403);
    const s = await req("POST", "/api/auth/setup-code", {}, bearer);
    expect(s.body.url).toMatch(/^http:\/\/localhost:8787\/setup#[A-Za-z0-9_-]{30,}$/);
    expect((await req("POST", "/api/auth/setup-code", {})).status).toBe(401);           // anonymous can't mint codes
  });
  it("registers a passkey, starts a session, and burns the code", async () => {
    const a = new SoftAuthenticator(), code = await setupCode();
    const r = await register(a, code);
    expect(r.status).toBe(200);
    expect(r.headers.get("Set-Cookie")).toMatch(/HttpOnly/i);
    expect(r.headers.get("Set-Cookie")).toMatch(/SameSite=Strict/i);
    expect((await req("GET", "/auth/status")).body).toEqual({ logged_in: true, has_passkeys: true });
    cookie = "";
    expect((await register(new SoftAuthenticator(), code)).status).toBe(403);            // single use
  });
  it("expired setup codes are rejected", async () => {
    const code = await setupCode();
    env.DB.db.exec("UPDATE setup_code SET expires_at = '2000-01-01T00:00:00Z'");
    expect((await register(new SoftAuthenticator(), code)).status).toBe(403);
  });
  it("rejects a registration made for another website", async () => {
    const code = await setupCode();
    expect((await register(new SoftAuthenticator(RP_ID, "https://evil.example"), code)).status).toBe(400);
  });
});

describe("login & sessions", () => {
  let a: SoftAuthenticator;
  beforeEach(async () => { a = new SoftAuthenticator(); await register(a, await setupCode()); await req("POST", "/auth/logout"); cookie = ""; });

  it("logs in with the registered passkey and protects data behind the session", async () => {
    expect((await req("GET", "/api/home")).status).toBe(401);
    const { v } = await login(a);
    expect(v.status).toBe(200);
    expect((await req("GET", "/api/home")).status).toBe(200);
  });
  it("rejects unknown keys, forged signatures, wrong origins and replayed challenges", async () => {
    expect((await login(new SoftAuthenticator())).v.status).toBe(401);
    expect((await login(a, { tamper: true })).v.status).toBe(401);
    expect((await login(a, { origin: "https://evil.example" })).v.status).toBe(401);
    const { o } = await login(a); cookie = "";
    const replay = await req("POST", "/auth/login/verify", { challenge_id: o.body.challenge_id, response: a.login(o.body.options) });
    expect(replay.status).toBe(400);
  });
  it("cookie writes need the X-Hybrid header (CSRF); the owner token does not", async () => {
    await login(a);
    expect((await req("POST", "/api/weight", { value: 172, local_date: "2026-11-01" })).status).toBe(403);
    expect((await req("POST", "/api/weight", { value: 172, local_date: "2026-11-01" }, { "X-Hybrid": "1" })).status).toBe(201);
    const keep = cookie; cookie = "";
    expect((await req("POST", "/api/weight", { value: 171.8, local_date: "2026-11-02" }, bearer)).status).toBe(201);
    cookie = keep;
  });
  it("expired sessions and logged-out sessions stop working", async () => {
    await login(a);
    const keep = cookie;
    await req("POST", "/auth/logout");
    cookie = keep;
    expect((await req("GET", "/api/home")).status).toBe(401);
    await login(a);
    env.DB.db.exec("UPDATE auth_session SET expires_at = '2000-01-01T00:00:00Z'");
    expect((await req("GET", "/api/home")).status).toBe(401);
  });
  it("you can't delete your only passkey; ingest stays owner-token only", async () => {
    await login(a);
    const pk = (await req("GET", "/api/auth/passkeys")).body.passkeys;
    expect(pk).toHaveLength(1);
    expect((await req("DELETE", "/api/auth/passkeys/" + pk[0].id, undefined, { "X-Hybrid": "1" })).status).toBe(409);
    expect((await req("POST", "/ingest/batch", {}, { "X-Hybrid": "1" })).status).toBe(401);
  });
  it("security headers are set on every response", async () => {
    const r = await req("GET", "/auth/status");
    expect(r.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("home", () => {
  it("returns computed numbers for the Today screen", async () => {
    for (let i = 0; i < 14; i++) {
      const d = new Date(Date.now() - (14 - i) * 864e5).toISOString().slice(0, 10);
      await req("POST", "/api/weight", { value: 172 - i * 0.1, local_date: d }, bearer);
    }
    await req("PUT", "/api/goal", { goal_weight_lb: 160 }, bearer);
    const h = (await req("GET", "/api/home", undefined, bearer)).body;
    expect(h.goal_lb).toBe(160);
    expect(h.weight.trend_lb).toBeGreaterThan(170);
    expect(h.weight.to_goal_lb).toBeGreaterThan(10);
    expect(h.logbook).toHaveLength(7);
    expect(h.this_week.coverage.days).toBe(7);
    expect(h.forecast.status).toBe("phase_not_cut");
  });
});
