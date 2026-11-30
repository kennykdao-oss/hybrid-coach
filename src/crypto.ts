// AES-256-GCM for secrets at rest (integration client secrets and OAuth tokens).
// Key: TOKEN_ENCRYPTION_KEY Worker secret, 32 random bytes base64. Format: "v1:<iv b64url>:<ciphertext b64url>".
// The AAD binds each ciphertext to its purpose, so a value can't be swapped into another field.

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function key(secret: string | undefined): Promise<CryptoKey> {
  if (!secret) throw new Error("TOKEN_ENCRYPTION_KEY is not configured");
  const raw = unb64(secret);
  if (raw.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be 32 bytes (base64)");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(secret: string | undefined, plaintext: string, purpose: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(purpose) }, await key(secret), new TextEncoder().encode(plaintext));
  return `v1:${b64u(iv)}:${b64u(new Uint8Array(ct))}`;
}

export async function decrypt(secret: string | undefined, blob: string, purpose: string): Promise<string> {
  const [v, iv, ct] = blob.split(":");
  if (v !== "v1" || !iv || !ct) throw new Error("Unrecognised ciphertext");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv), additionalData: new TextEncoder().encode(purpose) }, await key(secret), unb64u(ct));
  return new TextDecoder().decode(pt);
}
