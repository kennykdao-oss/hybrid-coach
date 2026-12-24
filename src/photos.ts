// The owner's pictures (D-044). Mounted under /api, so every route needs a passkey session or the owner token.
import { Hono } from "hono";
import { nowIso, ulid } from "./util";

export const photosApi = new Hono<{ Bindings: { DB: D1Database } }>();
const SLOTS = new Set(["lift", "run", "other", "rest", "coach"]), VARIANTS = new Set(["any", "dark"]);
const MAX_BYTES = 1_000_000;

/** The type is read from the file's first bytes; the browser's label is ignored, so HTML or SVG can never be stored. */
function imageType(b: Uint8Array): "image/jpeg" | "image/webp" | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const ascii = (from: number) => String.fromCharCode(...b.subarray(from, from + 4));
  return ascii(0) === "RIFF" && ascii(8) === "WEBP" ? "image/webp" : null;
}
function toB64(b: Uint8Array): string {
  if ("toBase64" in b) return (b as any).toBase64();
  let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(s: string): Uint8Array {
  if ("fromBase64" in Uint8Array) return (Uint8Array as any).fromBase64(s);
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

photosApi.get("/", async c => {
  const rows = (await c.env.DB.prepare("SELECT slot, variant, version FROM photo ORDER BY slot, variant").all<{ slot: string; variant: string; version: string }>()).results;
  return c.json({ photos: rows.map(r => ({ slot: r.slot, variant: r.variant, url: `/api/photos/${r.slot}/${r.variant}?v=${r.version}` })) });
});
photosApi.use("/:slot/:variant", async (c, next) => {
  if (!SLOTS.has(c.req.param("slot")) || !VARIANTS.has(c.req.param("variant"))) return c.json({ error: "Unknown picture." }, 404);
  await next();
});
photosApi.get("/:slot/:variant", async c => {
  const r = await c.env.DB.prepare("SELECT mime, data_b64 FROM photo WHERE slot = ? AND variant = ?").bind(c.req.param("slot"), c.req.param("variant")).first<{ mime: string; data_b64: string }>();
  if (!r) return c.json({ error: "No picture here." }, 404);
  c.header("Content-Type", r.mime); c.header("Cache-Control", "private, max-age=31536000, immutable"); // the address changes when the picture does
  return c.body(fromB64(r.data_b64) as any);
});
photosApi.put("/:slot/:variant", async c => {
  const tooBig = () => c.json({ error: "That picture is too large (1 MB at most)." }, 413);
  if (+(c.req.header("Content-Length") ?? 0) > MAX_BYTES) return tooBig();
  const b = new Uint8Array(await c.req.arrayBuffer());
  if (b.length > MAX_BYTES) return tooBig();
  const mime = imageType(b);
  if (!mime) return c.json({ error: "Send a JPEG or WebP picture." }, 415);
  await c.env.DB.prepare(`INSERT INTO photo (slot, variant, mime, data_b64, version, updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT (slot, variant) DO UPDATE SET mime=excluded.mime, data_b64=excluded.data_b64, version=excluded.version, updated_at=excluded.updated_at`)
    .bind(c.req.param("slot"), c.req.param("variant"), mime, toB64(b), ulid(), nowIso()).run();
  return c.json({ ok: true });
});
photosApi.delete("/:slot/:variant", async c => {
  await c.env.DB.prepare("DELETE FROM photo WHERE slot = ? AND variant = ?").bind(c.req.param("slot"), c.req.param("variant")).run();
  return c.json({ ok: true });
});
