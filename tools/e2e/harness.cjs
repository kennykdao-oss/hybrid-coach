// Runs named browser checks against tools/e2e/server.ts. Usage: node tools/e2e/look.cjs [name filter]. LOOK_OUT=<dir> also saves screenshots.
const path = require("path"), fs = require("fs"), os = require("os"), { pathToFileURL } = require("url");
const root = path.join(__dirname, "../..");
const { chromium } = require("playwright");
const checks = [];
exports.check = (name, opts, fn) => (typeof opts === "function" ? checks.push({ name, opts: {}, fn: opts }) : checks.push({ name, opts, fn }));
exports.eq = (a, b, what = "value") => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what}: expected ${y}, got ${x}`); };
exports.ok = (v, what) => { if (!v) throw new Error(what); };
exports.until = async (fn, what, ms = 4000) => { const t = performance.now(); for (;;) { try { if (await fn()) return; } catch {} if (performance.now() - t > ms) throw new Error("timed out: " + what); await new Promise(r => setTimeout(r, 40)); } };

async function build() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hybrid-e2e-")), "server.mjs");
  const text = { ".html": "text", ".css": "text", ".js.txt": "text", ".webmanifest": "text", ".svg": "text", ".md": "text", ".sql": "text", ".png": "binary", ".txt": "text" };
  await require(path.join(root, "node_modules/esbuild")).build({ entryPoints: [path.join(__dirname, "server.ts")], bundle: true, platform: "node", target: "node20", format: "esm", outfile: out, loader: text, logLevel: "error",
    define: { "import.meta.dirname": JSON.stringify(path.join(root, "test")) }, banner: { js: `import { createRequire } from "node:module"; const require = createRequire(${JSON.stringify(__filename)});` } });
  return import(pathToFileURL(out));
}
exports.main = async () => {
  const filter = process.argv[2], { start, NOW } = await build(), browser = await chromium.launch(), out = process.env.LOOK_OUT;
  if (out) fs.mkdirSync(out, { recursive: true });
  const jobs = checks.flatMap(c => (c.opts.themes || ["light"]).map(theme => ({ c, theme, name: c.name + (c.opts.themes ? ` [${theme}]` : "") }))).filter(j => !filter || j.name.includes(filter));
  // Synthetic pictures for checks that ask for { photos: true }: a gray gradient per kind.
  const pg = await browser.newPage(), pics = {};
  for (const [k, a, b] of [["lift/any", "#777", "#222"], ["run/any", "#ddd", "#999"], ["run/dark", "#333", "#000"], ["other/any", "#bbb", "#555"], ["rest/any", "#eee", "#ccc"], ["coach/any", "#444", "#111"]])
    pics[k] = (await pg.evaluate(([a, b]) => { const c = document.createElement("canvas"); c.width = 390; c.height = 488; const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 390, 488); g.addColorStop(0, a); g.addColorStop(1, b); x.fillStyle = g; x.fillRect(0, 0, 390, 488); return c.toDataURL("image/jpeg"); }, [a, b])).split(",")[1];
  const flat = {}; for (const c of ["#fff", "#000"]) flat[c] = (await pg.evaluate(c => { const v = document.createElement("canvas"); v.width = 390; v.height = 844; const x = v.getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 390, 844); return v.toDataURL("image/jpeg"); }, c)).split(",")[1];
  const seedPics = o => typeof o === "string" ? Object.fromEntries(["lift", "run", "other", "rest", "coach"].map(k => [k + "/any", flat[o]])) : pics;
  await pg.close();
  // LOOK_PICS=<dir> with lift.webp, run.webp… shows your own local pictures in the screenshots.
  if (process.env.LOOK_PICS) for (const k of Object.keys(pics)) { const f = path.join(process.env.LOOK_PICS, k.split("/")[0] + ".webp"); if (k.endsWith("/any") && fs.existsSync(f)) { pics[k] = fs.readFileSync(f).toString("base64"); delete pics[k.replace("any", "dark")]; } }
  const total = jobs.length; let bad = 0;
  const one = async (srv, { c, theme, name }) => {
    await srv.reset({ ...c.opts.seed, ...(c.opts.photos ? { photos: seedPics(c.opts.photos) } : {}) }); srv.hits.length = 0;
    const wide = c.opts.wide, ctx = await browser.newContext({ viewport: wide ? { width: 1280, height: 900 } : { width: 390, height: 844 }, hasTouch: !wide, isMobile: !wide, colorScheme: theme, timezoneId: "America/New_York", locale: "en-US",
      deviceScaleFactor: out ? 2 : 1, reducedMotion: c.opts.motion ? "no-preference" : "reduce", serviceWorkers: "block" });
    // Web fonts are not needed for behaviour and may be unreachable here.
    if (!process.env.LOOK_FONTS) await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
    if (!c.opts.signedOut) await ctx.addCookies([{ ...srv.cookie, url: srv.url.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Strict" }]);
    const page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW)); page.setDefaultTimeout(5000);
    const errors = []; page.on("pageerror", e => errors.push("uncaught " + e.message));
    page.on("console", m => { const t = m.text() + " " + (m.location().url || ""); if (m.type() === "error" && !(c.opts.allow && c.opts.allow.test(t))) errors.push(t); });
    let open = 0, quiet = performance.now(); page.on("request", () => { open++; }); for (const e of ["requestfinished", "requestfailed"]) page.on(e, () => { open--; quiet = performance.now(); });
    const idle = () => exports.until(() => open <= 0 && performance.now() - quiet > 90, "page to settle", 6000);
    const go = async hash => { if (page.url().startsWith(srv.url)) await page.evaluate(h => { location.hash = h; }, hash); else await page.goto(srv.url + "/#" + hash); await page.waitForFunction(h => document.querySelector(`a[href="#${h}"][aria-current=page]`), hash); await idle(); };
    const shot = async (f, o) => { if (out) await page.screenshot({ path: path.join(out, `${f}-${theme}.png`), ...o }); };
    try { await c.fn({ page, ctx, srv, go, idle, shot, theme }); if (errors.length) throw new Error("console: " + errors.slice(0, 3).join(" | ")); if (process.env.LOOK_VERBOSE) console.log("ok   " + name); }
    catch (e) { bad++; console.log("FAIL " + name + "\n     " + String(e.message).split("\n").slice(0, 5).join("\n     ")); if (out) await page.screenshot({ path: path.join(out, `FAIL-${bad}.png`) }).catch(() => {}); }
    await ctx.close();
  };
  await Promise.all(Array.from({ length: Math.min(4, total) }, async () => { const srv = await start(); for (let j; (j = jobs.shift());) await one(srv, j); srv.close(); }));
  await browser.close(); console.log(`${total - bad}/${total} browser checks passed`); process.exit(bad || !total ? 1 : 0);
};
