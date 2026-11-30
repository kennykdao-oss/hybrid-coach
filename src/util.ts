const ENC = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** ULID: time-sortable unique id. */
export function ulid(now = Date.now()): string {
  let t = "", n = now; for (let i = 0; i < 10; i++) { t = ENC[n % 32] + t; n = Math.floor(n / 32); }
  const r = crypto.getRandomValues(new Uint8Array(16)); let s = ""; for (const b of r) s += ENC[b % 32];
  return t + s;
}
export const nowIso = () => new Date().toISOString();
/** Stable JSON (sorted keys) so equal payloads hash equally. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v as object).sort().filter(k => (v as any)[k] !== undefined)
    .map(k => JSON.stringify(k) + ":" + stableJson((v as any)[k])).join(",") + "}";
  return JSON.stringify(v ?? null);
}
export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
export const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
