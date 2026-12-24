// Behaviour the redesign must not lose. Written and passing against the app as it was before the redesign.
const { check, eq, ok, until } = require("./harness.cjs");
const text = (page, sel) => page.locator(sel).innerText();
const wk = (srv, slot, week = 2) => srv.q("SELECT * FROM training_session WHERE week = ? AND slot = ?", week, slot)[0];
const openLift = async (page, srv, slot = "LB") => { await page.locator(`.tcard[data-sid="${wk(srv, slot).id}"]`).click(); await page.waitForSelector("#tsheet"); };
const sets = (srv, slot = "LB", week = 2) => srv.q("SELECT exercise_key k, kind, set_index i, ROUND(weight_kg / 0.45359237, 1) lb, reps, rpe, done FROM training_set WHERE session_id = ? ORDER BY k, kind, i", wk(srv, slot, week).id);

for (const r of ["today", "train", "history", "coach", "review", "settings"])
  check(`page ${r} renders without errors or sideways scroll`, async ({ page, go }) => {
    await go(r); ok((await text(page, "#main")).length > 60, "page has content");
    const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); ok(w[0] <= w[1], `sideways scroll ${w}`);
  });
check("tabs are the six the owner uses, with the review count", async ({ page, go }) => {
  await go("today"); eq(await page.locator("nav.tabs a span:not(.badge)").allInnerTexts(), ["Today", "Train", "History", "Coach", "Review", "Settings"]);
  eq(await text(page, "nav.tabs .badge"), "2");
});
check("wide screens use the sidebar", { wide: true }, async ({ page, go }) => { await go("today"); ok(await page.locator("nav.side").isVisible(), "sidebar"); ok(!(await page.locator("nav.tabs").isVisible()), "no tab bar"); });
check("today keeps note, checklist, tiles, chart and logbook", async ({ page, go }) => {
  await go("today"); const t = await text(page, "#main");
  for (const x of ["trend weight", "Weigh in every morning", "Recovery", "Sleep", "Calories", "Protein", "Fiber"]) ok(t.includes(x), x);
  eq(await page.locator(".tile").count(), 6); ok(await page.locator("#wchart svg").count(), "chart"); ok(await page.locator("[data-day]").count() >= 7, "logbook");
});
check("weight can be logged", async ({ page, go, srv }) => {
  await go("history"); await page.locator("#fab").click(); await page.fill("#wv", "181.2"); await page.click("#ws"); await until(() => srv.q("SELECT ROUND(kg/0.45359237,1) lb FROM weight_measurement WHERE local_date='2026-12-24'")[0].lb === 181.2, "saved");
});
check("train: weeks and views", async ({ page, go }) => {
  await go("train"); eq(await page.locator("[data-tweek]").count(), 5); await page.click('[data-tweek="3"]'); await until(async () => (await page.getAttribute('[data-tweek="3"]', "aria-pressed")) === "true", "week 3"); ok((await text(page, "#tview")).includes("RPE 8"), "rpe");
  await page.click('[data-tview="block"]'); await page.waitForSelector("#t-evform"); const b = await text(page, "#tview"); for (const x of ["315 × 5 @ 7", "Sessions done", "Weekly mileage", "Christmas"]) ok(b.toLowerCase().includes(x.toLowerCase()), x);
  await page.click('[data-tview="program"]'); await until(async () => (await text(page, "#tview")).includes("Long Easy Run"), "program");
});
check("train: F45 switch and holiday warning", async ({ page, go, srv }) => {
  await go("train"); ok(await page.locator(".tnote").count() > 0, "collision note"); ok((await text(page, "#tview")).includes("F45 class"), "F45 on");
  await page.locator("label:has(#t-f45)").click(); await until(async () => !(await text(page, "#tview")).includes("F45 class"), "F45 off"); eq(srv.q("SELECT conditioning c FROM training_week WHERE week=2")[0].c, "own");
});
check("train: lb and kg", async ({ page, go }) => { await go("train"); await page.click('[data-unit="kg"]'); await until(async () => (await page.getAttribute('[data-unit="kg"]', "aria-pressed")) === "true", "kg"); await page.click('[data-tview="block"]'); await until(async () => (await text(page, "#tview")).includes("142.9 × 5"), "kg values"); });
check("train: hold and drag moves a workout, Undo puts it back", async ({ page, ctx, go, srv }) => {
  await go("train"); const from = page.locator(`.tcard[data-sid="${wk(srv, "LB").id}"]`), to = page.locator('.tday[data-tdate="2026-12-26"]');
  await from.scrollIntoViewIfNeeded(); await page.evaluate(() => scrollBy(0, 330)); const a = await from.boundingBox(), b = await to.boundingBox(), cdp = await ctx.newCDPSession(page);
  const t = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await t("touchStart", a.x + 60, a.y + 20); await page.waitForTimeout(450); ok(await page.locator(".tghost").count(), "card lifted");
  await t("touchMove", b.x + 90, b.y + 10); await t("touchMove", b.x + 90, b.y + 20); await t("touchEnd");
  await until(() => wk(srv, "LB").scheduled_date === "2026-12-26", "moved"); await page.click(".tundo"); await until(() => wk(srv, "LB").scheduled_date === "2026-12-24", "undone");
});
check("train: Move to inside a session", async ({ page, go, srv }) => { await go("train"); await openLift(page, srv); await page.selectOption("#tsheet [data-tmove]", "2026-12-25"); await until(() => wk(srv, "LB").scheduled_date === "2026-12-25", "moved"); });
check("train: typing a top set saves it and sets back-offs", async ({ page, go, srv }) => {
  await go("train"); await openLift(page, srv); const f = k => `#tsheet [data-kind="top"][data-f="${k}"]`;
  await page.fill(f("w"), "375"); await page.press(f("w"), "Tab"); await until(() => sets(srv).some(s => s.kind === "top" && s.lb === 375), "saved");
  await until(async () => (await page.getAttribute('#tsheet [data-kind="backoff"][data-i="0"][data-f="w"]', "placeholder")) === "337.5" || (await page.getAttribute('#tsheet [data-kind="backoff"][data-i="0"][data-f="w"]', "placeholder")) === "340", "90% back-off");
  await page.fill(f("rpe"), "8"); await page.press(f("rpe"), "Tab"); await until(() => sets(srv).some(s => s.kind === "top" && s.rpe === 8), "rpe");
});
check("train: tap to log as prescribed", async ({ page, go, srv }) => {
  await go("train"); await openLift(page, srv); await page.locator('#tsheet [data-tck="main|top|0"]').click(); await until(() => sets(srv).some(s => s.kind === "top" && s.done === 1 && s.lb > 300), "top logged"); await page.waitForTimeout(150);
  await page.locator('#tsheet [data-tck="main|backoff|0"]').click(); await until(() => sets(srv).some(s => s.kind === "backoff" && s.done === 1), "back-off logged");
});
check("train: warm-ups, short version, skip lift, finisher", async ({ page, go, srv }) => {
  await go("train"); await page.click('[data-tweek="4"]'); await page.waitForSelector('.tday[data-tdate="2027-01-07"]'); const id = wk(srv, "LB", 4).id;
  await page.locator(`.tcard[data-sid="${id}"]`).click(); await page.click("#tsheet .twarm summary"); await page.locator('#tsheet [data-tck="main|warmup|0"]').click(); await until(() => sets(srv, "LB", 4).some(s => s.kind === "warmup"), "warm-up");
  await page.fill("#t-fin", "5"); await page.press("#t-fin", "Tab"); await until(() => wk(srv, "LB", 4).finisher_done === 5, "finisher");
  await page.locator("#tsheet label:has([data-tflag=short_version])").click(); await until(() => wk(srv, "LB", 4).short_version === 1, "short");
  await page.locator("#tsheet button[data-tflag=main_skipped]").click(); await until(() => wk(srv, "LB", 4).main_skipped === 1, "skipped"); await page.locator("#tsheet button[data-off]").click(); await until(() => wk(srv, "LB", 4).main_skipped === 0, "restored");
});
check("train: superset, and add, edit and remove an exercise", async ({ page, go, srv }) => {
  await go("train"); await openLift(page, srv, "UA"); ok((await text(page, "#tsheet .tss")).includes("EZ Curl"), "superset"); eq(await page.locator("#tsheet .tsst").allInnerTexts(), ["A1", "A2"]);
  await page.click('#tsheet [data-tedit="new"]'); await page.fill("[data-exform] [name=name]", "Test Fly"); await page.click("[data-exform] [type=submit]"); await until(async () => (await text(page, "#tsheet")).includes("Test Fly"), "added");
  await page.click('#tsheet [aria-label="Edit Test Fly"]'); await page.fill("[data-exform] [name=sets]", "4"); await page.click("[data-exform] [type=submit]"); await until(async () => (await text(page, '#tsheet .tex:has-text("Test Fly")')).includes("4×"), "edited");
  await page.click('#tsheet [aria-label="Edit Test Fly"]'); await page.click("[data-tremove]"); await until(async () => !(await text(page, "#tsheet .tin")).includes("Test Fly"), "removed");
  await page.click(".tundo"); await until(async () => (await text(page, "#tsheet .tin")).includes("Test Fly"), "undo");
});
check("train: low recovery version", async ({ page, go, srv }) => { srv.run("UPDATE whoop_recovery SET recovery_score = 25 WHERE cycle_id = 1000"); await go("train"); await openLift(page, srv); ok((await text(page, ".trecov")).includes("25%"), "banner"); await page.click('button[data-tflag="low_recovery"]'); await until(() => wk(srv, "LB").low_recovery === 1, "on"); });
check("train: finish, reopen and skip", async ({ page, go, srv }) => {
  await go("train"); await openLift(page, srv); await page.click('[data-tfinish="done"]'); await until(() => wk(srv, "LB").status === "done", "done"); await until(async () => !(await page.locator("#tsheet").count()), "closed");
  await openLift(page, srv); await page.click('[data-tfinish="planned"]'); await until(() => wk(srv, "LB").status === "planned", "reopened"); await page.waitForSelector('[data-tfinish="skipped"]'); await page.click('[data-tfinish="skipped"]'); await until(() => wk(srv, "LB").status === "skipped", "skipped");
});
check("train: run shows WHOOP numbers and zones; miles by hand", async ({ page, go, srv }) => {
  await go("train"); await page.locator(`.tcard[data-sid="${wk(srv, "EZ").id}"]`).click(); await page.waitForSelector(".tzones"); ok((await text(page, ".tbody")).includes("138"), "heart rate"); eq(await page.locator(".tzones span").count(), 6);
  await page.locator(`.tcard[data-sid="${wk(srv, "LR").id}"]`).click(); await page.waitForSelector("#t-mi"); await page.fill("#t-mi", "4.1"); await page.click("#t-mi-save"); await until(() => wk(srv, "LR").run_miles_manual === 4.1, "miles");
});
check("train: sets logged with no signal are kept and sent once", { allow: /ERR_FAILED|ERR_INTERNET|Failed to load/ }, async ({ page, go, srv }) => {
  await go("train"); await openLift(page, srv); await page.route("**/sets", r => r.abort()); const w = '#tsheet [data-kind="backoff"][data-i="1"][data-f="r"]';
  await page.fill(w, "6"); await page.press(w, "Tab"); await until(async () => (await text(page, "#toast")).includes("No signal. Saved on this phone, will sync."), "message"); eq(sets(srv).length, 0, "not sent yet");
  await page.unroute("**/sets"); srv.hits.length = 0; await page.evaluate(() => dispatchEvent(new Event("online"))); await until(() => sets(srv).length === 1, "synced"); await page.waitForTimeout(200); eq(srv.hits.filter(h => h.path.endsWith("/sets")).length, 1, "requests");
});
check("train: plan around, and starting a block", async ({ page, go, srv }) => {
  await go("train"); await page.click('[data-tview="block"]'); await page.waitForSelector("#t-evform"); await page.fill("#t-ev-t", "Work trip"); await page.fill("#t-ev-a", "2027-01-05"); await page.click("#t-evform [type=submit]"); await until(async () => (await text(page, "#tview")).includes("Work trip"), "added");
  await page.locator('.tevrow:has-text("Work trip") [data-tdelev]').click(); await until(async () => !(await text(page, "#tview")).includes("Work trip"), "removed");
});
check("train: start screen when there is no block", { seed: { block: false } }, async ({ page, go, srv }) => { await go("train"); await page.click("#t-go"); await until(() => srv.q("SELECT COUNT(*) n FROM training_block")[0].n === 1, "started"); });
check("history: ranges and day detail", async ({ page, go }) => {
  await go("history"); ok(await page.locator("#hchart svg").count(), "chart"); await page.click('[data-r="365"]'); await page.waitForLoadState("networkidle"); await page.click('[data-r="all"]'); await page.waitForLoadState("networkidle");
  await page.locator('[data-day="2026-12-22"]').first().click(); await page.waitForSelector("#d-close"); ok((await text(page, ".sheet")).includes("recovery"), "detail"); await page.click("#d-prev"); await until(async () => (await text(page, ".sheet")).includes("21 Dec"), "previous day"); await page.click("#d-close");
});
check("coach: priorities, and reject with a note", async ({ page, go, srv }) => {
  await go("coach"); const t = await text(page, "#main"); for (const x of ["slower than planned", "Good week", "safety check", "Log both weekend days"]) ok(t.includes(x), x);
  await page.locator('label:has([data-item="a1"])').click(); await until(() => srv.q("SELECT status s FROM action_item WHERE id='a1'")[0].s === "done", "ticked");
  page.on("dialog", d => d.accept("not now")); await page.click("[data-reject]"); await until(() => srv.q("SELECT status s, decision_note n FROM proposal")[0].n === "not now", "rejected");
});
check("sign-in, approval and cancelled approval with Face ID", { signedOut: true, allow: /./ }, async ({ page, ctx, srv, go }) => {
  const cdp = await ctx.newCDPSession(page); await cdp.send("WebAuthn.enable"); await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${srv.url}/setup#${await srv.setupCode()}`); await page.click("#go"); await page.waitForSelector("nav.tabs"); await go("coach"); await page.waitForSelector("[data-approve]");
  const status = () => srv.q("SELECT status s FROM proposal")[0].s, versions = () => srv.q("SELECT COUNT(*) n FROM target_version")[0].n, n = versions();
  await page.evaluate(() => { window.realGet = navigator.credentials.get; navigator.credentials.get = () => Promise.reject(new DOMException("x", "NotAllowedError")); }); await page.click("[data-approve]"); await until(async () => (await text(page, "#toast")).includes("cancelled"), "message"); eq([status(), versions()], ["pending", n], "nothing changed");
  await page.evaluate(() => { navigator.credentials.get = window.realGet; }); await page.click("[data-approve]"); await until(() => status() === "approved", "approved"); eq(versions(), n + 1);
  const p = srv.hits.map(h => h.path); ok(p.findLastIndex(x => x.endsWith("/approve/options")) < p.findLastIndex(x => x.endsWith("/approve")), "Face ID first");
  await go("settings"); await page.click("#logout"); await page.waitForSelector("#go"); await page.click("#go"); await page.waitForSelector("nav.tabs");
});
check("review: keep one, mark the rest", async ({ page, go, srv }) => {
  await go("review"); await page.locator('[data-a="keep"][data-id="i1"]').click(); await until(() => srv.q("SELECT status s FROM import_issue WHERE id='i1'")[0].s === "kept", "kept"); await until(async () => (await page.locator('[data-a="exclude"]').count()) === 1, "row gone");
  await page.click("#dismiss-all"); await until(() => srv.q("SELECT COUNT(*) n FROM import_issue WHERE status='open'")[0].n === 0, "all");
});
check("settings: every section is there and saves", async ({ page, go, srv }) => {
  await go("settings"); const t = (await text(page, "#main")).toLowerCase(); for (const x of ["phase & targets", "goal weight", "devices", "notifications", "claude connector", "iphone shortcut", "whoop", "your data"]) ok(t.includes(x), x);
  for (const s of ["#export", "#logout", "#logout-all", "#add-dev", "#ph-save", "#tg-own", "#cc-copy", "#ip-new", "#wh-save"]) ok(await page.locator(s).count(), s);
  await page.fill("#goal", "172"); await page.click("#goal-save"); await until(() => srv.q("SELECT target_value v FROM goal WHERE status='active'")[0].v === 172, "goal"); await page.click("#tg-own summary"); await page.click("#tg-check"); await until(async () => (await text(page, "#tg-out")).includes("2,300"), "check");
});
