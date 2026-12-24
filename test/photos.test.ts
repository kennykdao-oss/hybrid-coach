import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { D1Shim } from "./d1shim";

const TOKEN = "t".repeat(40);
let env: any;
const req = (method: string, path: string, body?: Uint8Array, type = "image/jpeg", token = TOKEN) =>
  app.request(path, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body ? { "Content-Type": type } : {}) }, body }, env);
const jpeg = (n = 5000, fill = 7) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const webp = () => new Uint8Array([...Buffer.from("RIFF"), 1, 2, 3, 4, ...Buffer.from("WEBPVP8 "), 9, 200, 255, 0]);
const list = async () => ((await (await req("GET", "/api/photos")).json()) as any).photos;
beforeEach(() => { env = { DB: new D1Shim(), OWNER_TOKEN: TOKEN }; });

describe("photos", () => {
  it("needs sign-in for everything", async () => {
    await req("PUT", "/api/photos/lift/any", jpeg());
    for (const [m, p] of [["GET", ""], ["GET", "/lift/any"], ["PUT", "/lift/any"], ["DELETE", "/lift/any"]] as const)
      expect((await req(m, "/api/photos" + p, m === "PUT" ? jpeg() : undefined, "image/jpeg", "")).status, m + p).toBe(401);
  });
  it("returns the same bytes, privately cached", async () => {
    for (const [body, type] of [[jpeg(), "image/jpeg"], [webp(), "image/webp"]] as const) {
      expect((await req("PUT", "/api/photos/run/any", body)).status).toBe(200);
      const r = await req("GET", "/api/photos/run/any");
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(body);
      expect(r.headers.get("Content-Type")).toBe(type);
      expect(r.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    }
  });
  it("judges the file by its bytes, not its label", async () => {
    for (const s of ["<!doctype html><script>1</script>", "<svg xmlns='http://www.w3.org/2000/svg'/>", ""])
      expect((await req("PUT", "/api/photos/lift/any", new Uint8Array(Buffer.from(s)))).status).toBe(415);
    expect(await list()).toEqual([]);
  });
  it("refuses files over 1 MB and unknown slots", async () => {
    expect((await req("PUT", "/api/photos/lift/any", jpeg(1_000_001))).status).toBe(413);
    expect((await req("PUT", "/api/photos/lift/any", jpeg(1_000_000))).status).toBe(200);
    for (const p of ["face/any", "lift/blue"]) for (const m of ["GET", "PUT", "DELETE"]) expect((await req(m, "/api/photos/" + p, m === "PUT" ? jpeg() : undefined)).status).toBe(404);
  });
  it("replacing keeps one row with a new address; deleting removes it", async () => {
    await req("PUT", "/api/photos/lift/any", jpeg()); const [a] = await list();
    expect(a).toMatchObject({ slot: "lift", variant: "any" }); expect(a.url).toMatch(/^\/api\/photos\/lift\/any\?v=/);
    await req("PUT", "/api/photos/lift/any", jpeg(6000, 8)); const after = await list();
    expect(after).toHaveLength(1); expect(after[0].url).not.toBe(a.url);
    expect((await req("DELETE", "/api/photos/lift/any")).status).toBe(200);
    expect((await req("GET", "/api/photos/lift/any")).status).toBe(404);
  });
  it("stays out of the export and the connector", async () => {
    await req("PUT", "/api/photos/lift/any", jpeg());
    expect(Object.keys(((await (await req("GET", "/api/export")).json()) as any).tables)).not.toContain("photo");
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("../src/mcp.ts", import.meta.url), "utf8")).not.toMatch(/photo/i);
  });
});
