// Web Push sender (RFC 8030) with message encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292), WebCrypto only.
// Payloads are end-to-end encrypted to the device; the push service (Apple, Google, Mozilla, Microsoft) sees only ciphertext.
import { decrypt, encrypt } from "./crypto";
import { nowIso } from "./util";

export type PushEnv = { DB: D1Database; TOKEN_ENCRYPTION_KEY?: string; ORIGIN?: string };
export type Sub = { id: string; endpoint: string; p256dh: string; auth: string };

const enc = new TextEncoder();
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

/** Only the browsers' real push services. A subscription naming any other host is refused (no server-side requests to arbitrary URLs). */
export function allowedEndpoint(endpoint: string): boolean {
  let u: URL; try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
  const h = u.hostname;
  return /(^|\.)push\.apple\.com$/.test(h) || h === "fcm.googleapis.com" || h === "updates.push.services.mozilla.com" || /\.notify\.windows\.com$/.test(h);
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}

/** RFC 8291 aes128gcm body for one device (single record). */
export async function encryptPayload(p256dh: string, authSecret: string, plaintext: Uint8Array, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const uaPub = unb64u(p256dh), auth = unb64u(authSecret);
  if (uaPub.length !== 65 || auth.length !== 16) throw new Error("bad subscription keys");
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as any, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), uaPub, asPub), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(plaintext, new Uint8Array([2]))));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

/** The server's VAPID key pair, created once. */
export async function vapid(env: PushEnv): Promise<{ publicKey: string; privateKey: CryptoKey }> {
  let row = await env.DB.prepare("SELECT public_key, private_jwk_enc FROM push_key WHERE id = 'vapid'").first<any>();
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const pub = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey) as ArrayBuffer));
    const jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", kp.privateKey));
    await env.DB.prepare("INSERT OR IGNORE INTO push_key (id, public_key, private_jwk_enc, created_at) VALUES ('vapid', ?, ?, ?)")
      .bind(pub, await encrypt(env.TOKEN_ENCRYPTION_KEY, jwk, "push:vapid"), nowIso()).run();
    row = await env.DB.prepare("SELECT public_key, private_jwk_enc FROM push_key WHERE id = 'vapid'").first<any>();
  }
  const jwk = JSON.parse(await decrypt(env.TOKEN_ENCRYPTION_KEY, row.private_jwk_enc, "push:vapid"));
  return { publicKey: row.public_key, privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
}

export async function vapidHeader(endpoint: string, keys: { publicKey: string; privateKey: CryptoKey }, subject: string, now = Date.now()) {
  const part = (o: unknown) => b64u(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.publicKey}`;
}

export type Message = { title: string; body: string; url: string; tag: string };
/** Sends to one device. Returns the push service status; 404/410 mean the device unsubscribed. */
export async function sendPush(env: PushEnv, sub: Sub, msg: Message, keys?: { publicKey: string; privateKey: CryptoKey }) {
  if (!allowedEndpoint(sub.endpoint)) return { status: 0, gone: true };
  const k = keys ?? await vapid(env);
  const body = await encryptPayload(sub.p256dh, sub.auth, enc.encode(JSON.stringify(msg)));
  try {
    const r = await fetch(sub.endpoint, { method: "POST", body, signal: AbortSignal.timeout(10_000), headers: {
      Authorization: await vapidHeader(sub.endpoint, k, env.ORIGIN ?? "https://hybrid.kennykdao.workers.dev"),
      "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "21600", Urgency: "normal" } });
    return { status: r.status, gone: r.status === 404 || r.status === 410 };
  } catch { return { status: 0, gone: false }; }
}
