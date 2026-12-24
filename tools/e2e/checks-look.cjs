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
