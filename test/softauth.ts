import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
const RP_ID = "localhost", ORIGIN = "http://localhost:8787";
const b64u = (b: Uint8Array | Buffer) => isoBase64URL.fromBuffer(new Uint8Array(b));
export /** Software passkey: a real P-256 key producing WebAuthn "none" attestations and ES256 assertions. */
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

