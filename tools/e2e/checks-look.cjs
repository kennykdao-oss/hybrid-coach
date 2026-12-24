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
