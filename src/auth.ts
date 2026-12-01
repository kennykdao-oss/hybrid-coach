// Passkey login (WebAuthn) for the single owner, plus session handling used by the API middleware.
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { z } from "zod";
import { nowIso, sha256, timingSafeEqual, ulid } from "./util";

export type AuthEnv = { DB: D1Database; OWNER_TOKEN?: string; RP_ID?: string; ORIGIN?: string; RP_NAME?: string };
export const COOKIE = "__Host-hybrid";
const SESSION_DAYS = 30, CHALLENGE_MIN = 5, SETUP_HOURS = 24, MAX_FAILS_PER_HOUR = 20;
const USER_ID = new Uint8Array([...new TextEncoder().encode("hybrid-owner")]);

const plus = (ms: number) => new Date(Date.now() + ms).toISOString();
const randomToken = (bytes = 32) => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(bytes)));
function rp(env: AuthEnv) {
  if (!env.RP_ID || !env.ORIGIN) throw new Error("RP_ID / ORIGIN not configured");
  return { rpID: env.RP_ID, origin: env.ORIGIN, rpName: env.RP_NAME ?? "HYBRID" };
}
async function logEvent(db: D1Database, kind: string, detail?: string) {
  await db.prepare("INSERT INTO auth_event (id, kind, detail, created_at) VALUES (?,?,?,?)").bind(ulid(), kind, detail ?? null, nowIso()).run();
}
async function tooManyFailures(db: D1Database) {
  const n = await db.prepare("SELECT COUNT(*) n FROM auth_event WHERE kind LIKE '%_fail' AND created_at > ?").bind(plus(-3600_000)).first<number>("n");
  return (n ?? 0) >= MAX_FAILS_PER_HOUR;
}

// ---------- sessions ----------
export type Principal = { kind: "session" | "owner_token" };
export async function principalFrom(c: any): Promise<Principal | null> {
  const env = c.env as AuthEnv;
  const bearer = (c.req.header("Authorization") ?? "").replace(/^Bearer /, "");
  if (bearer && env.OWNER_TOKEN && env.OWNER_TOKEN.length >= 32 && timingSafeEqual(bearer, env.OWNER_TOKEN)) return { kind: "owner_token" };
  const tok = getCookie(c, COOKIE);
  if (!tok) return null;
  const h = await sha256(tok);
  const s = await env.DB.prepare("SELECT expires_at FROM auth_session WHERE token_hash = ?").bind(h).first<{ expires_at: string }>();
  if (!s || s.expires_at < nowIso()) return null;
  return { kind: "session" };
}
async function startSession(c: any, credentialId: string) {
  const tok = randomToken(), env = c.env as AuthEnv;
  await env.DB.prepare("INSERT INTO auth_session (token_hash, credential_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?,?,?,?,?,?)")
    .bind(await sha256(tok), credentialId, nowIso(), plus(SESSION_DAYS * 86400_000), nowIso(), (c.req.header("User-Agent") ?? "").slice(0, 200)).run();
  setCookie(c, COOKIE, tok, { path: "/", httpOnly: true, secure: true, sameSite: "Strict", maxAge: SESSION_DAYS * 86400 });
}

/** Creates a one-time setup code. Returned once; only its hash is stored. */
export async function createSetupCode(env: AuthEnv, label?: string) {
  const code = randomToken(24);
  await env.DB.prepare("INSERT INTO setup_code (code_hash, label, created_at, expires_at) VALUES (?,?,?,?)")
    .bind(await sha256(code), label ?? null, nowIso(), plus(SETUP_HOURS * 3600_000)).run();
  return { code, expires_at: plus(SETUP_HOURS * 3600_000), url: `${rp(env).origin}/setup#${code}` };
}
async function validSetupCode(db: D1Database, code: string) {
  if (!code || code.length > 100) return null;
  return db.prepare("SELECT code_hash FROM setup_code WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?").bind(await sha256(code), nowIso()).first<{ code_hash: string }>();
}
async function takeChallenge(db: D1Database, id: string, kind: string) {
  const ch = await db.prepare("SELECT challenge, expires_at FROM auth_challenge WHERE id = ? AND kind = ?").bind(id, kind).first<{ challenge: string; expires_at: string }>();
  await db.prepare("DELETE FROM auth_challenge WHERE id = ? OR expires_at < ?").bind(id, nowIso()).run();   // single use
  return ch && ch.expires_at > nowIso() ? ch.challenge : null;
}
async function saveChallenge(db: D1Database, challenge: string, kind: string) {
  const id = ulid();
  await db.prepare("INSERT INTO auth_challenge (id, challenge, kind, expires_at) VALUES (?,?,?,?)").bind(id, challenge, kind, plus(CHALLENGE_MIN * 60_000)).run();
  return id;
}

// ---------- routes ----------
export const auth = new Hono<{ Bindings: AuthEnv }>();
const fail = (c: any, msg: string, status = 400) => c.json({ error: msg }, status);

auth.get("/status", async c => {
  const p = await principalFrom(c);
  const n = await c.env.DB.prepare("SELECT COUNT(*) n FROM auth_credential").first<number>("n");
  return c.json({ logged_in: p?.kind === "session", has_passkeys: (n ?? 0) > 0 });
});

auth.post("/register/options", async c => {
  const b = z.object({ setup_code: z.string().max(100) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return fail(c, "Missing setup code.");
  if (await tooManyFailures(c.env.DB)) return fail(c, "Too many attempts. Try again in an hour.", 429);
  if (!(await validSetupCode(c.env.DB, b.data.setup_code))) { await logEvent(c.env.DB, "setup_fail"); return fail(c, "This setup link is invalid, used or expired. Ask for a new one.", 403); }
  const existing = (await c.env.DB.prepare("SELECT id, transports FROM auth_credential").all<any>()).results;
  const { rpID, rpName } = rp(c.env);
  const options = await generateRegistrationOptions({
    rpName, rpID, userName: "owner", userDisplayName: "HYBRID owner", userID: USER_ID, attestationType: "none",
    excludeCredentials: existing.map(e => ({ id: e.id, transports: e.transports ? JSON.parse(e.transports) : undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return c.json({ options, challenge_id: await saveChallenge(c.env.DB, options.challenge, "register") });
});

auth.post("/register/verify", async c => {
  const b = z.object({ setup_code: z.string().max(100), challenge_id: z.string().max(40), response: z.any(), label: z.string().max(60).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!b.success) return fail(c, "Malformed request.");
  const db = c.env.DB, code = await validSetupCode(db, b.data.setup_code);
  if (!code) { await logEvent(db, "setup_fail"); return fail(c, "This setup link is invalid, used or expired.", 403); }
  const challenge = await takeChallenge(db, b.data.challenge_id, "register");
  if (!challenge) return fail(c, "The request timed out. Try again.", 400);
  const { rpID, origin } = rp(c.env);
  let v;
  try { v = await verifyRegistrationResponse({ response: b.data.response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); }
  catch { v = null; }
  if (!v?.verified) { await logEvent(db, "register_fail"); return fail(c, "Passkey could not be verified.", 400); }
  const cr = v.registrationInfo.credential, now = nowIso();
  await db.batch([
    db.prepare("INSERT INTO auth_credential (id, public_key, counter, transports, label, device_type, backed_up, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(cr.id, isoBase64URL.fromBuffer(cr.publicKey), cr.counter, cr.transports ? JSON.stringify(cr.transports) : null, b.data.label ?? "Passkey",
        v.registrationInfo.credentialDeviceType, v.registrationInfo.credentialBackedUp ? 1 : 0, now),
    db.prepare("UPDATE setup_code SET used_at = ? WHERE code_hash = ?").bind(now, code.code_hash),
  ]);
  await logEvent(db, "register_ok", b.data.label);
  await startSession(c, cr.id);
  return c.json({ ok: true });
});

// ---------- passkey assertions (login and step-up) ----------
/** Assertion options bound to a purpose (e.g. "login", "approve:<proposal id>", "oauth"). The challenge is single use. */
export async function assertionOptions(env: AuthEnv, kind: string) {
  const options = await generateAuthenticationOptions({ rpID: rp(env).rpID, userVerification: "required" });
  return { options, challenge_id: await saveChallenge(env.DB, options.challenge, kind) };
}
/** Verifies a fresh, user-verified passkey assertion for `kind`. Returns the credential id or an error message. */
export async function verifyAssertion(env: AuthEnv, challengeId: string, kind: string, response: any): Promise<{ credentialId: string } | { error: string; status: number }> {
  const db = env.DB;
  if (await tooManyFailures(db)) return { error: "Too many attempts. Try again in an hour.", status: 429 };
  const challenge = await takeChallenge(db, challengeId, kind);
  if (!challenge) return { error: "The request timed out. Try again.", status: 400 };
  const cred = await db.prepare("SELECT * FROM auth_credential WHERE id = ?").bind(String(response?.id ?? "").slice(0, 1024)).first<any>();
  if (!cred) { await logEvent(db, `${kind.split(":")[0]}_fail`, "unknown credential"); return { error: "This passkey isn't registered with HYBRID.", status: 401 }; }
  const { rpID, origin } = rp(env);
  let v;
  try {
    v = await verifyAuthenticationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: cred.id, publicKey: isoBase64URL.toBuffer(cred.public_key), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined } });
  } catch { v = null; }
  if (!v?.verified) { await logEvent(db, `${kind.split(":")[0]}_fail`); return { error: "Passkey could not be verified.", status: 401 }; }
  await db.prepare("UPDATE auth_credential SET counter = ?, last_used_at = ? WHERE id = ?").bind(v.authenticationInfo.newCounter, nowIso(), cred.id).run();
  return { credentialId: cred.id };
}

auth.post("/login/options", async c => {
  if (await tooManyFailures(c.env.DB)) return fail(c, "Too many attempts. Try again in an hour.", 429);
  return c.json(await assertionOptions(c.env, "login"));
});

auth.post("/login/verify", async c => {
  const b = z.object({ challenge_id: z.string().max(40), response: z.object({ id: z.string().max(1024) }).passthrough() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return fail(c, "Malformed request.");
  const r = await verifyAssertion(c.env, b.data.challenge_id, "login", b.data.response);
  if ("error" in r) return fail(c, r.error, r.status);
  await startSession(c, r.credentialId);
  return c.json({ ok: true });
});

auth.post("/logout", async c => {
  const tok = getCookie(c, COOKIE);
  if (tok) await c.env.DB.prepare("DELETE FROM auth_session WHERE token_hash = ?").bind(await sha256(tok)).run();
  deleteCookie(c, COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

// ---------- authenticated management (mounted under /api/auth) ----------
export const authAdmin = new Hono<{ Bindings: AuthEnv }>();
authAdmin.post("/setup-code", async c => {
  const b = z.object({ label: z.string().max(60).optional() }).safeParse(await c.req.json().catch(() => ({})));
  return c.json(await createSetupCode(c.env, b.success ? b.data.label : undefined), 201);
});
authAdmin.get("/passkeys", async c => c.json({ passkeys: (await c.env.DB.prepare("SELECT id, label, device_type, backed_up, created_at, last_used_at FROM auth_credential ORDER BY created_at").all()).results }));
authAdmin.delete("/passkeys/:id", async c => {
  const n = await c.env.DB.prepare("SELECT COUNT(*) n FROM auth_credential").first<number>("n");
  if ((n ?? 0) <= 1) return fail(c, "You can't remove your only passkey.", 409);
  await c.env.DB.prepare("DELETE FROM auth_credential WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});
authAdmin.post("/sign-out-everywhere", async c => {
  await c.env.DB.prepare("DELETE FROM auth_session").run();
  return c.json({ ok: true });
});
