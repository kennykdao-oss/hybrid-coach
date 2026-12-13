import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { app } from "../src/index";
import { dueKinds, eveningMessage, localParts, morningMessage, runReminders } from "../src/notify";
import { allowedEndpoint, b64u, unb64u } from "../src/webpush";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40), KEY = Buffer.alloc(32, 7).toString("base64");
const APPLE = "https://web.push.apple.com/QGuQyavXutnMb3ZvGw0Ug6DSQGgLjBaXsF1zEe0Gp4fYwH8f";
let env: any, sent: { url: string; init: any }[], status = 201;
const call = async (method: string, path: string, body?: unknown, token = TOKEN) => {
  const r = await app.request(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined }, env);
  return { status: r.status, body: await r.json() as any };
};
const S = webcrypto.subtle as unknown as SubtleCrypto;
const enc = new TextEncoder();
const cat = (...a: Uint8Array[]) => Uint8Array.from(a.flatMap(x => [...x]));
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  return new Uint8Array(await S.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await S.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), len * 8));
}
/** A phone: its own key pair and auth secret; decrypts what the server sends (RFC 8291). */
async function device() {
  const kp = await S.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const pub = new Uint8Array(await S.exportKey("raw", kp.publicKey) as ArrayBuffer), auth = webcrypto.getRandomValues(new Uint8Array(16));
  return { sub: { endpoint: APPLE, keys: { p256dh: b64u(pub), auth: b64u(auth) } },
    async open(body: Uint8Array) {
      const salt = body.slice(0, 16), idlen = body[20]!, asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
      const shared = new Uint8Array(await S.deriveBits({ name: "ECDH", public: await S.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []) } as any, kp.privateKey, 256));
      const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), pub, asPub), 32);
      const key = await S.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
      const pt = new Uint8Array(await S.decrypt({ name: "AES-GCM", iv: await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, key, ct));
      expect(pt[pt.length - 1]).toBe(2);
      return JSON.parse(new TextDecoder().decode(pt.slice(0, -1)));
    } };
}

beforeEach(() => {
  env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN, TOKEN_ENCRYPTION_KEY: KEY, ORIGIN: "https://hybrid.example.dev", TZ_DEFAULT: "America/New_York", COACH_URL: "https://claude.ai/artifact/x" };
  sent = []; status = 201;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => { sent.push({ url, init }); return new Response(null, { status }); }));
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-13T20:00:00Z"));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("scheduling", () => {
  it("knows local time across DST", () => {
    expect(localParts(new Date("2026-12-20T16:00:00Z"), "America/New_York")).toEqual({ date: "2026-12-20", hour: 11, weekday: 0 });
    expect(localParts(new Date("2027-07-04T15:00:00Z"), "America/New_York")).toEqual({ date: "2027-07-04", hour: 11, weekday: 0 });
    expect(localParts(new Date("2026-12-15T04:30:00Z"), "America/New_York")).toMatchObject({ date: "2026-12-14", hour: 23, weekday: 1 });
  });
  it("picks reminders by local hour and preference", () => {
    const P = [{ kind: "checkin", enabled: 1, hour: 11 }, { kind: "morning", enabled: 1, hour: 7 }, { kind: "evening", enabled: 1, hour: 20 }];
    expect(dueKinds({ hour: 11, weekday: 0 }, P)).toEqual(["checkin"]);
    expect(dueKinds({ hour: 18, weekday: 0 }, P)).toEqual(["checkin_followup"]);
    expect(dueKinds({ hour: 11, weekday: 1 }, P)).toEqual([]);
    expect(dueKinds({ hour: 7, weekday: 3 }, P)).toEqual(["morning"]);
    expect(dueKinds({ hour: 7, weekday: 3 }, P.map(p => ({ ...p, enabled: 0 })))).toEqual([]);
    expect(dueKinds({ hour: 18, weekday: 0 }, [{ kind: "checkin", enabled: 1, hour: 19 }])).toEqual([]);
  });
  it("writes messages only when there's something to do", () => {
    const lift: any = { id: "a", title: "Lower A · Squat", kind: "lift", optional: false, status: "planned", deload: false, main: { name: "Back Squat", reps: 5, rpe: 7 }, prim: null, miles: null };
    const f45: any = { ...lift, id: "b", title: "F45 class", kind: "cond", optional: true, main: null };
    expect(morningMessage([lift, f45], 72)).toMatchObject({ title: "Today: Lower A · Squat", body: "Back Squat: work up to 1×5 at RPE 7, then back-offs." });
    expect(morningMessage([lift], 38)!.body).toMatch(/^Recovery is 38%/);
    expect(morningMessage([{ ...lift, status: "done" }], null)).toBeNull();
    expect(morningMessage([], null)).toBeNull();
    expect(eveningMessage([lift, f45])!.body).toMatch(/^Lower A · Squat isn't marked done/);
    expect(eveningMessage([{ ...lift, status: "skipped" }, f45])).toBeNull();
  });
});

describe("devices and settings", () => {
  it("is owner-only and only accepts real push services", async () => {
    expect((await call("GET", "/api/notify", undefined, "")).status).toBe(401);
    const d = await device();
    expect((await call("POST", "/api/notify/subscriptions", { ...d.sub, endpoint: "https://evil.example.com/x" })).status).toBe(400);
    expect((await call("POST", "/api/notify/subscriptions", { ...d.sub, endpoint: "http://web.push.apple.com/x" })).status).toBe(400);
    expect((await call("POST", "/api/notify/subscriptions", { ...d.sub, keys: { p256dh: "abc", auth: "def" } })).status).toBe(400);
    expect(allowedEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(allowedEndpoint("https://push.apple.com.evil.io/x")).toBe(false);
    const r = await call("POST", "/api/notify/subscriptions", { ...d.sub, label: "iPhone" });
    expect(r.status).toBe(201);
    expect((await call("POST", "/api/notify/subscriptions", d.sub)).body.id).toBe(r.body.id);   // same device: upsert
    const g = await call("GET", "/api/notify");
    expect(g.body.vapid_public_key).toHaveLength(87);
    expect(g.body.devices).toEqual([expect.objectContaining({ id: r.body.id, label: "iPhone" })]);
    expect(JSON.stringify(g.body)).not.toContain(APPLE);   // endpoint never leaves the server
    expect(g.body.prefs.find((p: any) => p.kind === "checkin")).toEqual({ kind: "checkin", enabled: true, hour: 11 });
    expect((await call("PUT", "/api/notify/prefs", { kind: "morning", enabled: false, hour: 6 })).status).toBe(200);
    expect((await call("PUT", "/api/notify/prefs", { kind: "morning", enabled: true, hour: 25 })).status).toBe(400);
    expect((await call("GET", "/api/notify")).body.prefs.find((p: any) => p.kind === "morning")).toEqual({ kind: "morning", enabled: false, hour: 6 });
    // The private key is stored encrypted.
    expect(env.DB.db.prepare("SELECT private_jwk_enc FROM push_key").get().private_jwk_enc).toMatch(/^v1:/);
    expect((await call("POST", "/api/notify/unsubscribe", { endpoint: APPLE })).status).toBe(200);
    expect((await call("GET", "/api/notify")).body.devices).toEqual([]);
  });
  it("test notification is encrypted to the device and signed with VAPID", async () => {
    expect((await call("POST", "/api/notify/test")).status).toBe(400);
    const d = await device(); await call("POST", "/api/notify/subscriptions", d.sub);
    expect((await call("POST", "/api/notify/test")).body).toEqual({ sent: 1, failed: 0 });
    const { url, init } = sent[0]!;
    expect(url).toBe(APPLE); expect(init.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(await d.open(init.body)).toMatchObject({ title: "HYBRID", url: "/#settings" });
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(init.headers.Authorization)!;
    const [h, p, sig] = t!.split(".");
    const pub = await S.importKey("raw", unb64u(k!), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await S.verify({ name: "ECDSA", hash: "SHA-256" }, pub, unb64u(sig!), enc.encode(`${h}.${p}`))).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(unb64u(p!)))).toMatchObject({ aud: "https://web.push.apple.com", sub: "https://hybrid.example.dev" });
  });
});

describe("hourly reminders", () => {
  it("does nothing without a device", async () => {
    expect(await runReminders(env, new Date("2026-12-20T16:00:00Z"))).toEqual([]);
    expect(sent).toHaveLength(0);
  });
  it("morning and evening follow the training schedule, once per day", async () => {
    const d = await device(); await call("POST", "/api/notify/subscriptions", d.sub);
    await call("POST", "/api/training/blocks", { start_date: "2026-12-14" });
    const mon7 = new Date("2026-12-14T12:00:00Z");
    expect(await runReminders(env, mon7)).toEqual([{ kind: "morning", sent: 1, failed: 0 }]);
    expect(await d.open(sent[0]!.init.body)).toMatchObject({ title: "Today: Lower A · Squat", url: "/#train" });
    expect(await runReminders(env, mon7)).toEqual([]);                      // already sent today
    expect(await runReminders(env, new Date("2026-12-15T01:00:00Z"))).toEqual([{ kind: "evening", sent: 1, failed: 0 }]);   // Mon 8 pm ET
    expect((await d.open(sent[1]!.init.body)).body).toMatch(/Lower A · Squat isn't marked done/);
    // Logged → no evening nudge the next day for a done session; Saturday rest day in an F45 week → no morning message.
    const tue = env.DB.db.prepare("SELECT id FROM training_session WHERE week = 1 AND slot = 'UA'").get();
    await call("PATCH", `/api/training/sessions/${tue.id}`, { status: "done" });
    expect(await runReminders(env, new Date("2026-12-16T01:00:00Z"))).toEqual([]);
    expect(await runReminders(env, new Date("2026-12-19T12:00:00Z"))).toMatchObject([{ kind: "morning" }]);   // Sat: F45 class (optional)
    expect(env.DB.db.prepare("SELECT COUNT(*) n FROM notification_log").get().n).toBe(3);
  });
  it("Sunday check-in at 11, follow-up at 6 pm only if not done; gone devices are removed", async () => {
    const d = await device(); await call("POST", "/api/notify/subscriptions", d.sub);
    await call("POST", "/api/training/blocks", { start_date: "2026-12-14" });
    expect(await runReminders(env, new Date("2026-12-20T16:00:00Z"))).toMatchObject([{ kind: "checkin", sent: 1 }]);
    expect(await d.open(sent[0]!.init.body)).toMatchObject({ title: "Weekly check-in", url: "https://claude.ai/artifact/x", body: expect.stringMatching(/^0 of 6 training sessions/) });
    expect(await runReminders(env, new Date("2026-12-20T23:00:00Z"))).toMatchObject([{ kind: "checkin_followup", sent: 1 }]);
    // Next Sunday the check-in happened → no follow-up.
    env.DB.db.prepare("INSERT INTO checkin (id, local_date, energy, author, created_at) VALUES ('c1', '2026-12-27', 4, 'hybrid_ai', '2026-12-27T17:00:00Z')").run();
    status = 410;
    expect(await runReminders(env, new Date("2026-12-27T23:00:00Z"))).toEqual([]);
    expect(await runReminders(env, new Date("2026-12-28T12:00:00Z"))).toEqual([{ kind: "morning", sent: 0, failed: 1 }]);
    expect((await call("GET", "/api/notify")).body.devices).toEqual([]);   // 410 Gone → unsubscribed
  });
});

describe("cron wiring", () => {
  it("the hourly trigger runs reminders, not the WHOOP sync", async () => {
    const worker = (await import("../src/index")).default as any;
    const d = await device(); await call("POST", "/api/notify/subscriptions", d.sub);
    vi.setSystemTime(new Date("2026-12-20T16:00:00Z"));
    const jobs: Promise<unknown>[] = [];
    await worker.scheduled({ cron: "0 * * * *" }, env, { waitUntil: (p: Promise<unknown>) => jobs.push(p) });
    await Promise.all(jobs);
    expect(sent.map(s => s.url)).toEqual([APPLE]);
    expect(await d.open(sent[0]!.init.body)).toMatchObject({ title: "Weekly check-in" });
  });
});
