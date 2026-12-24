// The redesign itself (docs/superpowers/specs/2026-12-24-visual-redesign-design.md).
const { check, eq, ok, until } = require("./harness.cjs");
const theme = page => page.evaluate(() => document.documentElement.dataset.theme);
const both = ["light", "dark"];

check("appearance: Dark sticks after a reload with no flash; System follows the phone", async ({ page, go }) => {
  await page.addInitScript(() => new MutationObserver((_, o) => { if (document.body) { window.themeAtBody = document.documentElement.dataset.theme; o.disconnect(); } }).observe(document, { childList: true, subtree: true }));
  await go("settings"); eq(await theme(page), "light"); await page.click('[data-theme-set="dark"]'); eq(await theme(page), "dark"); eq(await page.getAttribute('[data-theme-set="dark"]', "aria-pressed"), "true");
  await page.reload(); await page.waitForSelector("[data-theme-set]"); eq(await page.evaluate(() => window.themeAtBody), "dark", "theme before first paint"); eq(await page.getAttribute("meta[name=theme-color]", "content"), "#000000");
  eq(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(0, 0, 0)");
  await page.click('[data-theme-set="system"]'); eq(await theme(page), "light"); await page.emulateMedia({ colorScheme: "dark" }); await until(async () => (await theme(page)) === "dark", "follows phone");
});
check("sign-in page follows the theme and theme.js needs no login", { signedOut: true, themes: both }, async ({ page, srv, theme: t }) => {
  await page.goto(srv.url); await page.waitForSelector(".gate"); eq(await theme(page), t); const r = await page.request.get(srv.url + "/theme.js"); eq(r.status(), 200); ok(r.headers()["content-type"].includes("javascript"), "type");
});
const PAGES = ["today", "train", "history", "coach", "review", "settings"];
/** Visible controls under 44 px. A checkbox or radio counts by its label. */
const small = page => page.evaluate(() => [...document.querySelectorAll("button,a[href],select,summary,input")].filter(e => e.checkVisibility({ visibilityProperty: true })).flatMap(e => {
  const t = /checkbox|radio/.test(e.type) ? e.closest("label") || e : e, r = t.getBoundingClientRect();
  return r.width && r.height < 43.5 && !(e.matches("a") && e.closest("p,li")) ? [`${t.tagName}.${t.className} "${(t.innerText || t.id || t.name || "").slice(0, 24)}" ${Math.round(r.height)}`] : []; }));
check("shell: glass tab bar, theme on every page", { themes: both }, async ({ page, go, theme: t, shot }) => {
  for (const p of PAGES) { await go(p); await page.waitForTimeout(80); await shot(p, { fullPage: true });
    const s = await page.evaluate(() => { const c = getComputedStyle(document.querySelector("nav.tabs")); return [c.backdropFilter || c.webkitBackdropFilter, getComputedStyle(document.body).backgroundColor, document.documentElement.scrollWidth <= innerWidth]; });
    ok(s[0] && s[0].includes("blur"), `glass on ${p}: ${s[0]}`); eq(s[1], t === "dark" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)"); ok(s[2], "sideways scroll on " + p); }
});
for (const p of PAGES) check(`touch targets on ${p}`, async ({ page, go }) => { await go(p); await page.waitForTimeout(80); eq(await small(page), [], "too small"); });
check("touch targets: open session, block, program and day sheet", async ({ page, go, srv }) => {
  await go("train"); await page.locator(".tcard").nth(2).click(); await page.waitForSelector(".tzones"); eq(await small(page), [], "run card"); await page.click('[data-tview="block"]'); await page.waitForSelector("#t-evform"); eq(await small(page), [], "block");
  await page.click('[data-tview="week"]'); await page.waitForSelector(".tdays"); await page.locator(".tcard").nth(1).click(); await page.waitForSelector("#tsheet"); await page.click("#tsheet .twarm summary"); eq(await page.evaluate(() => document.activeElement && 1), 1);
  const inSheet = (await small(page)); eq(inSheet, [], "session"); await page.click('#tsheet [data-tedit="new"]'); await page.waitForSelector("[data-exform]"); eq(await small(page), [], "add exercise"); await page.locator("#tsheet [data-tclose]").first().click();
  await go("history"); await page.locator("[data-day]").first().click(); await page.waitForSelector("#d-close"); eq(await small(page), [], "day sheet");
});
check("the last row of every page scrolls clear of the tab bar", async ({ page, go }) => {
  for (const p of PAGES) { await go(p); await page.evaluate(() => scrollTo(0, 1e6)); const g = await page.evaluate(() => { const v = [...document.querySelectorAll("#main *")].filter(e => e.checkVisibility() && !e.children.length && e.getBoundingClientRect().height); return document.querySelector("nav.tabs").getBoundingClientRect().top - Math.max(...v.map(e => e.getBoundingClientRect().bottom)); }); ok(g > 60, `${p}: ${g}px of room`); }
});
/** A real PNG drawn in the page: colourful noise, so it compresses badly. */
const makePng = (page, w, h) => page.evaluate(([w, h]) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"), d = x.createImageData(w, h); for (let i = 0; i < d.data.length; i += 4) { d.data[i] = Math.random() * 255; d.data[i + 1] = i % 255; d.data[i + 2] = 40; d.data[i + 3] = 255; } x.putImageData(d, 0, 0); return c.toDataURL("image/png").split(",")[1]; }, [w, h]).then(b => Buffer.from(b, "base64"));
check("photos: added in Settings, black and white, small enough; failure keeps the old one", { allow: /413|Failed to load/ }, async ({ page, go, srv }) => {
  await go("settings"); await page.setInputFiles('[data-photo="lift/any"] input', { name: "a.png", mimeType: "image/png", buffer: await makePng(page, 1800, 1500) });
  await until(() => srv.q("SELECT COUNT(*) n FROM photo")[0].n === 1, "stored", 9000); const row = () => srv.q("SELECT slot, variant, mime, data_b64 d FROM photo")[0], first = row();
  eq([first.slot, first.variant, first.mime], ["lift", "any", "image/jpeg"]); ok(first.d.length * 0.75 < 1_000_000, "under 1 MB");
  const px = await page.evaluate(async d => { const i = new Image(); i.src = "data:image/jpeg;base64," + d; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const x = c.getContext("2d"); x.drawImage(i, 0, 0); const p = x.getImageData(0, 0, i.width, i.height).data; let max = 0; for (let k = 0; k < p.length; k += 404) max = Math.max(max, Math.abs(p[k] - p[k + 1]), Math.abs(p[k] - p[k + 2])); return [i.width, i.height, max]; }, first.d);
  eq(px.slice(0, 2), [1170, 975], "whole picture, scaled"); ok(px[2] <= 3, "gray, spread " + px[2]);
  await page.waitForSelector('[data-photo="lift/any"] img');
  await page.route("**/api/photos/lift/any", r => r.request().method() === "PUT" ? r.fulfill({ status: 413, json: { error: "That picture is too large (1 MB at most)." } }) : r.continue());
  await page.setInputFiles('[data-photo="lift/any"] input', { name: "b.png", mimeType: "image/png", buffer: await makePng(page, 60, 60) }); await until(async () => (await page.locator("#toast").innerText()).includes("too large"), "message"); eq(row().d, first.d); ok(await page.locator('[data-photo="lift/any"] img').count(), "still shown");
  await page.unroute("**/api/photos/lift/any"); await page.setInputFiles('[data-photo="run/any"] input', { name: "x.txt", mimeType: "text/plain", buffer: Buffer.from("hello") }); await until(async () => (await page.locator("#toast").innerText()).includes("open that picture"), "not a picture");
  eq(await small(page), [], "too small"); await page.click('[data-photo-del="lift/any"]'); await until(() => srv.q("SELECT COUNT(*) n FROM photo")[0].n === 0, "removed");
});
const T = (page, s) => page.locator(s).innerText(), num = page => T(page, "#t-num"), src = page => page.getAttribute("#t-pic img", "src");
const pick = async (page, d) => { await page.click(`[data-tday="${d}"]`); await until(async () => (await page.getAttribute(`[data-tday="${d}"]`, "aria-pressed")) === "true", d); };
check("today: title, calories and picture follow the chosen day", { photos: true, themes: both }, async ({ page, go, theme: t, shot }) => {
  await go("today"); await until(() => src(page), "picture"); await shot("today-lift"); const b = await page.locator("#t-pic img").boundingBox(); eq([b.x, b.y, b.width], [0, 0, 390], "picture reaches the edges"); eq([await T(page, "#t-title"), await num(page), await T(page, "#t-cap")], ["Lower B, Deadlift", "850", "kcal left"]); ok((await src(page)).startsWith("/api/photos/lift/any"), "lift");
  for (const x of ["112", "66%", "182.4"]) ok((await T(page, "#t-panel")).includes(x), x);
  await pick(page, "2026-12-27"); await until(async () => (await src(page)).startsWith(`/api/photos/run/${t === "dark" ? "dark" : "any"}`), "run picture"); eq([await T(page, "#t-title"), await num(page), await T(page, "#t-cap")], ["Long Easy Run", "2,300", "kcal target"]); await shot("today-run");
  await pick(page, "2026-12-22"); await until(async () => (await src(page)).startsWith("/api/photos/lift"), "lift again"); eq(await T(page, "#t-cap"), "kcal eaten"); eq(await small(page), [], "too small");
});
check("today: the title opens the workout; Move to works from there", { photos: true }, async ({ page, go, srv, idle }) => {
  const lb = srv.q("SELECT id FROM training_session WHERE week=2 AND slot='LB'")[0].id, lr = srv.q("SELECT id FROM training_session WHERE week=2 AND slot='LR'")[0].id;
  await go("today"); await page.click("#t-open"); await page.waitForSelector("#tsheet"); ok((await T(page, "#tsheet h2")).includes("Deadlift"), "deadlift session");
  await page.selectOption("#tsheet [data-tmove]", "2026-12-26"); await until(() => srv.q("SELECT scheduled_date d FROM training_session WHERE id=?", lb)[0].d === "2026-12-26", "moved"); await until(async () => (await T(page, "#toast")).includes("Moved"), "toast");
  await page.locator("#tsheet [data-tclose]").first().click(); await until(async () => (await T(page, "#t-title")) === "Rest day", "now rest"); await until(async () => (await src(page)).startsWith("/api/photos/rest"), "rest picture"); eq(await num(page), "700", "rest target 2,150");
  await pick(page, "2026-12-27"); await page.click("#t-open"); await page.waitForSelector(`.tcard[data-sid="${lr}"][aria-expanded="true"] #t-mi`);
});
check("today: moving in Train shows on Today", { photos: true }, async ({ page, go, srv }) => {
  await go("train"); await page.locator(".tcard", { hasText: "Deadlift" }).click(); await page.selectOption("#tsheet [data-tmove]", "2026-12-25"); await until(async () => (await T(page, "#toast")).includes("Moved"), "moved"); await page.locator("#tsheet [data-tclose]").first().click(); await go("today");
  await until(async () => (await T(page, "#t-title")) === "Rest day", "rest"); await pick(page, "2026-12-25"); eq(await T(page, "#t-title"), "Lower B, Deadlift and Upper B, Incline + Back");
});
check("today: no calorie target", { seed: { targets: false } }, async ({ page, go }) => { await go("today"); eq([await num(page), await T(page, "#t-cap"), await T(page, "#t-sub")], ["1,450", "kcal eaten", "No target set"]); ok(!/kcal left|kcal over/.test(await T(page, "#t-panel")), "no left/over"); });
check("today: no pictures, no block, no food", { seed: { block: false, food: false, targets: false } }, async ({ page, go, shot }) => { await go("today"); eq(await page.locator("#main img").count(), 0); eq([await T(page, "#t-title"), await num(page), await T(page, "#t-cap")], ["Rest day", "—", "No food logged"]); await shot("today-empty"); });
check("today: a picture that fails to load leaves no broken image", { photos: true, themes: both, allow: /404|Failed to load/ }, async ({ page, go, shot }) => {
  await page.route("**/api/photos/*/*", r => r.fulfill({ status: 404, json: {} })); await go("today"); await page.waitForTimeout(150); eq(await page.locator("#main img").count(), 0); eq(await num(page), "850"); ok(await page.locator("#t-panel").isVisible(), "panel"); await shot("today-plain");
});
check("today: sun and moon button matches Settings; plus logs weight", { photos: true }, async ({ page, go }) => {
  await go("today"); ok(!(await page.locator("#fab").isVisible()), "one weight button"); await page.click("#t-theme"); eq(await theme(page), "dark"); await go("settings"); eq(await page.getAttribute('[data-theme-set="dark"]', "aria-pressed"), "true");
  await go("today"); await page.click("#t-weight"); await page.waitForSelector("#wv"); await page.click("#wc"); await page.click('[data-tstat="recovery"]'); await page.waitForSelector("#d-close");
});
check("today: numbers count and settle when motion is on", { motion: true }, async ({ page, go }) => { await go("today"); await pick(page, "2026-12-22"); await until(async () => /^2,\d{3}$/.test(await num(page)), "settles"); await page.waitForTimeout(600); ok((await num(page)) === (await page.getAttribute("#t-num", "data-v")), "final value"); });

const bg = (page, s) => page.locator(s).first().evaluate(e => getComputedStyle(e).backgroundColor), RGB = { light: "rgb(10, 10, 10)", dark: "rgb(255, 255, 255)" };
check("train: today's card stands out, done cards are ticked, every view", { themes: both }, async ({ page, go, shot, theme: t }) => {
  await go("train"); eq(await bg(page, ".tday.today .tcard"), RGB[t], "today inverted"); eq(await page.locator(".tcard.st-done").count(), 3); eq(await page.locator(".tcard.st-done").first().evaluate(e => getComputedStyle(e, "::after").content), '""', "tick");
  await page.locator(".tcard").nth(2).click(); await page.waitForSelector(".tzones"); await shot("train-run"); await page.locator(".tcard").nth(2).click();
  await page.locator(".tcard", { hasText: "Deadlift" }).click(); await page.waitForSelector("#tsheet .tsets >> visible=true"); await shot("train-session");
  await page.locator("#tsheet").evaluate(e => e.scrollTo(0, e.scrollHeight)); const f = page.locator("#tsheet button", { hasText: /^Finish/ }).last(), b = await f.boundingBox(); ok(b && b.y + b.height < 844 - 20, "Finish is clear of the edge"); eq(await f.evaluate(e => { const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e.contains(h); }), true, "nothing covers Finish"); await shot("train-finish");
  await page.locator("#tsheet [data-tclose]").first().click();
  await page.click('[data-tview="block"]'); await page.waitForSelector("#t-evform"); await shot("train-block"); await page.click('[data-tview="program"]'); await page.waitForSelector(".tplan"); await shot("train-program");
});
check("train: a dragged card is glass", async ({ page, go }) => {
  await go("train"); const c = page.locator(".tcard", { hasText: "Deadlift" }), b = await c.boundingBox(); await page.mouse.move(b.x + 40, b.y + 20); await page.mouse.down(); await page.waitForTimeout(500); await page.mouse.move(b.x + 40, b.y + 40, { steps: 3 });
  if (await page.locator(".tghost").count()) ok(/blur/.test(await page.locator(".tghost").evaluate(e => getComputedStyle(e).backdropFilter)), "glass"); await page.mouse.up();
});
check("history: leads with the latest weight as the one big number", { themes: both }, async ({ page, go, shot }) => { await go("history"); eq((await T(page, "#h-now .big")).trim(), "182.4"); ok((await T(page, "#h-now")).includes("Thu 24 Dec"), "date"); await shot("history"); });
check("history: no weight yet shows a dash", async ({ page, go, srv }) => { srv.run("DELETE FROM weight_measurement"); await go("history"); eq((await T(page, "#h-now .big")).trim(), "—"); });
check("coach: proposal in a glass panel over the picture; safety and numbers above Approve", { photos: true, themes: both }, async ({ page, go, shot }) => {
  await go("coach"); await until(() => page.getAttribute("#c-pic img", "src"), "picture"); eq((await T(page, ".cpanel .big")).trim(), "2,050"); const t = await T(page, ".cpanel"); for (const x of ["Rest days", "2,150", "falling slower", "safety check", "3,000 mL"]) ok(t.includes(x), x);
  ok(t.indexOf("safety check") < t.indexOf("Approve"), "safety before approve"); ok(/blur/.test(await page.locator(".cpanel").evaluate(e => getComputedStyle(e).backdropFilter)), "glass"); await shot("coach");
});
check("coach: no picture, no proposal", async ({ page, go, srv, shot }) => { srv.run("DELETE FROM proposal"); await go("coach"); eq(await page.locator("#c-pic img").count(), 0); eq(await page.locator(".cpanel").count(), 0); ok((await T(page, "#main")).includes("Nothing to decide"), "says so"); await shot("coach-none"); });
/** Contrast of every visible piece of text against the pixels really behind it (text hidden, screenshot taken, 5% worst pixels ignored as edges). */
const lowContrast = async page => {
  const texts = await page.evaluate(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) { if (!n.data.trim()) continue; const p = n.parentElement; if (p.closest("svg,option,script,style,:disabled")) continue; const r = document.createRange(); r.selectNodeContents(n); const b = r.getClientRects()[0]; if (!b || b.width < 3 || b.y < 0 || b.bottom > innerHeight || b.x < 0) continue;
      if ([[1, 1], [b.width / 2, b.height / 2], [b.width - 1, b.height - 1], [1, b.height - 1], [b.width - 1, 1]].some(([dx, dy]) => { const hit = document.elementFromPoint(b.x + dx, b.y + dy); return !hit || !(p.contains(hit) || hit.contains(p) && !hit.matches(".scrim")); })) continue; let o = 1; for (let e = p; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; out.push({ t: n.data.trim().slice(0, 30), c: getComputedStyle(p).color, o, x: b.x, y: b.y, w: b.width, h: b.height }); } return out; });
  const st = await page.addStyleTag({ content: "*{-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important;caret-color:transparent!important}" }); const png = (await page.screenshot()).toString("base64"); await st.evaluate(e => e.remove());
  return page.evaluate(async ([png, texts]) => { const i = new Image(); i.src = "data:image/png;base64," + png; await i.decode(); const cv = document.createElement("canvas"); cv.width = i.width; cv.height = i.height; const x = cv.getContext("2d", { willReadFrequently: true }); x.drawImage(i, 0, 0); const k = i.width / innerWidth;
    const lum = c => { const [r, g, b] = c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    return texts.map(t => { const p = x.getImageData(t.x * k, t.y * k, Math.max(1, t.w * k), Math.max(1, t.h * k)).data, m = t.c.match(/[\d.]+/g).map(Number), a = (m[3] ?? 1) * t.o, rs = []; for (let j = 0; j < p.length; j += 16) { const b = [p[j], p[j + 1], p[j + 2]], f = b.map((v, q) => m[q] * a + v * (1 - a)), A = lum(f), B = lum(b); rs.push((Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05)); } rs.sort((u, v) => u - v); return { t: t.t, r: Math.round(rs[Math.floor(rs.length * 0.05)] * 100) / 100, c: t.c }; }).filter(t => t.r < 4.5).map(t => `${t.t}: ${t.r} ${t.c}`); }, [png, texts]);
};
for (const c of ["#fff", "#000"]) check(`contrast: text on glass over an all-${c === "#fff" ? "white" : "black"} picture`, { photos: c, themes: both }, async ({ page, go }) => {
  await go("today"); await until(() => src(page), "picture"); eq(await lowContrast(page), [], "today"); await pick(page, "2026-12-27"); eq(await lowContrast(page), [], "today, run");
  await page.click("#t-weight"); await page.waitForSelector("#wv"); eq(await lowContrast(page), [], "weight sheet"); await page.click("#wc"); await page.click("#t-theme"); await page.click("#t-theme");
  await go("coach"); await until(() => page.getAttribute("#c-pic img", "src"), "coach picture"); eq(await lowContrast(page), [], "coach"); await page.evaluate(() => scrollTo(0, 180)); eq(await lowContrast(page), [], "coach scrolled");
});
check("contrast: every page, top to bottom", { themes: both }, async ({ page, go }) => {
  const bad = []; for (const r of ["train", "history", "coach", "review", "settings", "today"]) { await go(r); const h = await page.evaluate(() => document.body.scrollHeight); for (let y = 0; y < Math.min(h, 4200); y += 600) { await page.evaluate(y => scrollTo(0, y), y); for (const b of await lowContrast(page)) bad.push(`${r} ${b}`); } }
  await go("train"); await page.locator(".tcard", { hasText: "Deadlift" }).click(); await page.waitForSelector("#tsheet"); bad.push(...await lowContrast(page)); eq([...new Set(bad)], []);
});
const puts = srv => srv.hits.filter(h => h.path.endsWith("/sets")).length, stored = srv => srv.q("SELECT COUNT(*) n FROM training_set WHERE reps = 6")[0].n;
check("today: sets logged with no signal are sent when back on Today, once each", { allow: /ERR_FAILED|Failed to load/ }, async ({ page, go, srv }) => {
  await go("today"); await page.click("#t-open"); await page.waitForSelector("#tsheet"); await page.route("**/sets", r => r.abort());
  for (const i of [0, 1]) { const w = `#tsheet [data-kind="backoff"][data-i="${i}"][data-f="r"]`; await page.fill(w, "6"); await page.press(w, "Tab"); await until(() => page.evaluate(n => Object.keys(localStorage).some(k => { try { return JSON.parse(localStorage[k]).length === n; } catch { return false; } }), i + 1), "queued"); }
  await until(async () => (await T(page, "#toast")).includes("No signal"), "message"); srv.hits.length = 0; await page.unroute("**/sets"); await page.locator("#tsheet [data-tclose]").first().click(); await until(() => stored(srv) === 2, "both saved"); await page.waitForTimeout(150); eq(puts(srv), 2, "sent once each");
});
check("today: reopening a workout sends waiting sets first", { allow: /ERR_FAILED|Failed to load/ }, async ({ page, go, srv }) => {
  await go("today"); await page.click("#t-open"); await page.waitForSelector("#tsheet"); await page.route("**/sets", r => r.abort()); const w = '#tsheet [data-kind="backoff"][data-i="1"][data-f="r"]'; await page.fill(w, "6"); await page.press(w, "Tab"); await until(async () => (await T(page, "#toast")).includes("No signal"), "message");
  await page.locator("#tsheet [data-tclose]").first().click(); await page.waitForSelector("#t-open"); await page.unroute("**/sets"); await page.click("#t-open"); await page.waitForSelector("#tsheet"); eq(await page.inputValue(w), "6");
});
check("today: still usable when the week can't be loaded", { allow: /500|Failed to load/ }, async ({ page, go }) => { await page.route("**/api/week", r => r.fulfill({ status: 500, json: { error: "x" } })); await go("today"); ok((await T(page, "#main")).includes("Logbook"), "rest of the page"); await page.click("#fab"); await page.waitForSelector("#wv"); });
check("reopening the app on a new day refreshes Today", async ({ page, go, srv }) => {
  await go("today"); await pick(page, "2026-12-22"); srv.hits.length = 0; const back = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await back(); await page.waitForTimeout(150); eq(srv.hits.length, 0, "same day: left alone");
  await page.clock.setFixedTime(new Date("2026-12-25T14:00:00Z")); await back(); await until(() => srv.hits.some(h => h.path === "/api/week"), "reloaded"); await until(async () => (await page.getAttribute('[data-tday="2026-12-24"]', "aria-pressed")) === "true", "opens on today, not the day picked yesterday");
});
check("leaving a page before it loads breaks nothing", async ({ page, go, idle }) => {
  await go("today"); for (const p of ["coach", "passkeys"]) await page.route(`**/api/${p === "coach" ? "coach" : "auth/passkeys"}`, async r => { await new Promise(d => setTimeout(d, 400)); await r.continue(); });
  for (const p of ["coach", "settings"]) { await page.evaluate(p => { location.hash = p; }, p); await page.waitForTimeout(60); } await page.evaluate(() => { location.hash = "today"; }); await page.waitForSelector("#t-theme"); await page.waitForTimeout(500); await idle();
  await page.click("#t-theme"); eq(await page.getAttribute("#t-theme", "aria-label"), "Switch to light");
});
check("settings: export says pictures are left out", async ({ page, go }) => { await go("settings"); ok(/except your pictures/.test(await T(page, "#main")), "wording"); });
