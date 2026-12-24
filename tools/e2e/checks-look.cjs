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
