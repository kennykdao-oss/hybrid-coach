// HYBRID dashboard v1. Plain ES module, no framework. All numbers come from /api (computed server-side).
// Every server string is escaped before it touches the DOM.

const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const f1 = n => (n == null ? "—" : (Math.round(n * 10) / 10).toFixed(1));
const f0 = n => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dObj = iso => new Date(iso + "T12:00:00Z");
const fmtShort = iso => `${dObj(iso).getUTCDate()} ${MON[dObj(iso).getUTCMonth()]}`;
const fmtLong = iso => `${WD[dObj(iso).getUTCDay()]} ${fmtShort(iso)}`;
const localToday = () => new Date().toLocaleDateString("en-CA");
const daysBetween = (a, b) => Math.round((dObj(b) - dObj(a)) / 864e5);
const addDays = (iso, n) => new Date(dObj(iso).getTime() + n * 864e5).toISOString().slice(0, 10);

// ---------------- API ----------------
async function call(path, { method = "GET", body } = {}) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { "Content-Type": "application/json", ...(method !== "GET" ? { "X-Hybrid": "1" } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path.startsWith("/api/")) { boot(); throw new Error("Please sign in again."); }
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

// ---------------- WebAuthn (passkeys) ----------------
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0)).buffer;
const toB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function registerPasskey(code, label) {
  const { options, challenge_id } = await call("/auth/register/options", { method: "POST", body: { setup_code: code } });
  const cred = await navigator.credentials.create({ publicKey: { ...options, challenge: fromB64u(options.challenge), user: { ...options.user, id: fromB64u(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map(c => ({ ...c, id: fromB64u(c.id) })) } });
  const response = { id: cred.id, rawId: toB64u(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults(), authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    response: { clientDataJSON: toB64u(cred.response.clientDataJSON), attestationObject: toB64u(cred.response.attestationObject),
      transports: cred.response.getTransports ? cred.response.getTransports() : [] } };
  await call("/auth/register/verify", { method: "POST", body: { setup_code: code, challenge_id, response, label } });
}
async function loginPasskey() {
  const { options, challenge_id } = await call("/auth/login/options", { method: "POST" });
  const cred = await navigator.credentials.get({ publicKey: { ...options, challenge: fromB64u(options.challenge),
    allowCredentials: (options.allowCredentials || []).map(c => ({ ...c, id: fromB64u(c.id) })) } });
  const response = { id: cred.id, rawId: toB64u(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults(),
    response: { clientDataJSON: toB64u(cred.response.clientDataJSON), authenticatorData: toB64u(cred.response.authenticatorData),
      signature: toB64u(cred.response.signature), userHandle: cred.response.userHandle ? toB64u(cred.response.userHandle) : undefined } };
  await call("/auth/login/verify", { method: "POST", body: { challenge_id, response } });
}
const passkeyError = e => (e && e.name === "NotAllowedError" ? "Face ID was cancelled or timed out. Try again." : (e && e.message) || "Something went wrong.");

// ---------------- icons ----------------
const IC = {
  today: '<path d="M4 6h16M4 12h10M4 18h7"/>', history: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  review: '<path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', face: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/><path d="M9 9v1.5M15 9v1.5M12 9v4h-1M9 16c1.6 1.3 4.4 1.3 6 0"/>',
};
const ico = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IC[k]}</svg>`;

// ---------------- UI helpers ----------------
function toast(msg) { const t = $("#toast"); t.innerHTML = `<div class="toast">${esc(msg)}</div>`; clearTimeout(toast.h); toast.h = setTimeout(() => (t.innerHTML = ""), 3000); }
function sheet(html) {
  $("#overlay").innerHTML = `<div class="scrim" id="scrim"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  $("#scrim").addEventListener("click", e => { if (e.target.id === "scrim") closeSheet(); });
}
const closeSheet = () => ($("#overlay").innerHTML = "");
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
function spark(vals, color) {
  const v = vals.filter(x => x != null); if (v.length < 2) return "";
  const lo = Math.min(...v), hi = Math.max(...v), n = vals.length;
  const pts = vals.map((x, i) => (x == null ? null : `${((i / (n - 1)) * 100).toFixed(1)},${(25 - ((x - lo) / (hi - lo || 1)) * 21).toFixed(1)}`)).filter(Boolean).join(" ");
  return `<svg viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" style="stroke:${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
}
function lineChart(el, o) {
  const W = Math.max(280, el.clientWidth || 600), H = o.h || 220, pl = 40, pr = 12, pt = 10, pb = 24;
  const xs = o.x0, xe = o.x1, x = v => pl + ((v - xs) / (xe - xs || 1)) * (W - pl - pr);
  let lo = Infinity, hi = -Infinity;
  o.series.forEach(s => s.pts.forEach(p => { if (p[1] != null) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); } }));
  if (o.ref != null) { lo = Math.min(lo, o.ref); hi = Math.max(hi, o.ref); }
  if (!isFinite(lo)) { el.innerHTML = `<p class="muted small">No weigh-ins in this range yet.</p>`; return; }
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const raw = (hi - lo) / 4, p10 = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p10, step = (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p10;
  const y = v => pt + ((hi - v) / (hi - lo)) * (H - pt - pb);
  let g = "";
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) g += `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" stroke="${css("--grid")}"/><text x="${pl - 6}" y="${y(v) + 3.5}" text-anchor="end">${step < 1 ? v.toFixed(1) : Math.round(v)}</text>`;
  (o.xt || []).forEach(([v, l]) => (g += `<text x="${x(v)}" y="${H - 6}" text-anchor="middle">${esc(l)}</text>`));
  if (o.ref != null) g += `<line x1="${pl}" x2="${W - pr}" y1="${y(o.ref)}" y2="${y(o.ref)}" stroke="${css("--good")}" stroke-dasharray="4 4"/><text x="${W - pr}" y="${y(o.ref) - 5}" text-anchor="end" style="fill:${css("--good")}">goal ${esc(o.ref)}</text>`;
  o.series.forEach(s => {
    if (s.dots) s.pts.forEach(p => { if (p[1] != null) g += `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="${s.r || 2.3}" fill="${s.color}" opacity=".55"/>`; });
    else { let d = "", pen = false; s.pts.forEach(p => { if (p[1] == null) { pen = false; return; } d += (pen ? "L" : "M") + x(p[0]).toFixed(1) + "," + y(p[1]).toFixed(1); pen = true; });
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.w || 2.4}" stroke-linejoin="round" stroke-linecap="round"/>`; }
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.aria)}">${g}</svg>`;
}
function logRow(d, isToday) {
  const sc = 2900, k = d.kcal, tk = d.target_kcal, open = d.completeness && !["complete", "estimated", "corrected"].includes(d.completeness);
  const cap = k == null ? "No food logged" : `${f0(k)}${tk ? ` of ${f0(tk)}` : ""} kcal${d.completeness === "provisional" ? " so far" : d.completeness === "partial" || d.completeness === "needs_review" ? " · partial log" : ""}`;
  const extra = [d.protein_g != null ? `${f0(d.protein_g)} g protein` : null, d.sleep_hours != null ? `slept ${f1(d.sleep_hours)} h` : null, d.steps != null ? `${f0(d.steps)} steps` : null].filter(Boolean).join(" · ");
  return `<div class="log"><div><div class="dn">${dObj(d.date).getUTCDate()}</div><div class="lwd ${isToday ? "now" : ""}">${WD[dObj(d.date).getUTCDay()].toUpperCase()}</div></div>
    <div><div class="top"><span><b style="font-weight:500">${d.weight_lb != null ? f1(d.weight_lb) : "—"}</b> ${d.weight_delta_lb != null ? `<span class="${d.weight_delta_lb <= 0 ? "down" : "up"}">${d.weight_delta_lb > 0 ? "+" : ""}${f1(d.weight_delta_lb)}</span>` : ""}</span><span class="tag">${esc(d.day_type)}</span></div>
    <div class="lbar">${k != null ? `<span class="${open ? "dash" : ""}" style="width:${Math.min(100, (k / sc) * 100)}%"></span>` : ""}${tk ? `<i style="left:${(tk / sc) * 100}%"></i>` : ""}</div>
    <div class="cap">${esc(cap)}${extra ? " · " + esc(extra) : ""}</div></div></div>`;
}

// ---------------- screens: auth ----------------
function gate(inner) { $("#root").innerHTML = `<div class="gate"><div class="box"><div class="wm">HYBR<i>I</i>D</div>${inner}</div></div>`; }
function loginScreen(hasPasskeys) {
  gate(hasPasskeys
    ? `<p class="muted">Nutrition. Recovery. Performance.</p><button class="btn primary" id="go" style="min-height:52px">${ico("face")}Sign in with Face ID</button><p class="err" id="err" hidden></p>`
    : `<p>HYBRID isn't set up on any device yet.</p><p class="muted">Open the one-time setup link you were sent, on the device you want to use.</p>`);
  $("#go")?.addEventListener("click", async () => {
    const b = $("#go"); b.disabled = true;
    try { await loginPasskey(); boot(); } catch (e) { $("#err").hidden = false; $("#err").textContent = passkeyError(e); b.disabled = false; }
  });
}
function setupScreen(code) {
  const guess = /iPhone/.test(navigator.userAgent) ? "iPhone" : /Mac/.test(navigator.userAgent) ? "Mac" : "This device";
  gate(`<h1>Set up Face ID</h1><p class="muted">This creates a passkey on this device. It's how you'll sign in to HYBRID: no password, nothing to remember. The link works once and expires after 24 hours.</p>
    <div class="field"><label for="lbl">Device name</label><input class="inp" id="lbl" maxlength="60" value="${esc(guess)}"></div>
    <button class="btn primary" id="go" style="min-height:52px">${ico("face")}Create passkey</button><p class="err" id="err" hidden></p>`);
  $("#go").addEventListener("click", async () => {
    const b = $("#go"); b.disabled = true;
    try { await registerPasskey(code, $("#lbl").value.trim() || guess); sessionStorage.removeItem("hybrid-setup"); history.replaceState(null, "", "/#today"); boot(); toast("Face ID is set up."); }
    catch (e) { $("#err").hidden = false; $("#err").textContent = passkeyError(e); b.disabled = false; }
  });
}

// ---------------- shell ----------------
const ROUTES = [["today", "Today"], ["history", "History"], ["review", "Review"], ["settings", "Settings"]];
let state = { route: "today", home: null };
function shell() {
  const badge = k => (k === "review" && state.home?.open_issues ? `<span class="badge">${state.home.open_issues}</span>` : "");
  const links = cls => ROUTES.map(([k, l]) => `<a href="#${k}" ${state.route === k ? 'aria-current="page"' : ""}>${ico(k)}<span>${l}</span>${badge(k)}</a>`).join("");
  $("#root").innerHTML = `<div class="shell"><nav class="side" aria-label="Main"><div class="wm">HYBR<i>I</i>D</div>${links()}</nav><main id="main"></main></div>
    <nav class="tabs" aria-label="Main">${links()}</nav><button class="fab" id="fab" aria-label="Log weight">${ico("plus")}Weight</button>`;
  $("#fab").addEventListener("click", weightSheet);
}
async function route() {
  state.route = (location.hash.slice(1) || "today").split("?")[0];
  if (!ROUTES.some(r => r[0] === state.route)) state.route = "today";
  shell();
  const m = $("#main");
  try { await ({ today, history: historyPage, review, settings }[state.route])(m); }
  catch (e) { m.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
window.addEventListener("hashchange", () => { if (location.pathname !== "/setup") route(); });
let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => state.redraw?.(), 150); });

// ---------------- Today ----------------
function buildNote(h) {
  const hl = (t, w) => `<span class="hl${w ? " w" : ""}">${esc(t)}</span>`;
  const hr = new Date().getHours(), greet = hr < 12 ? "Good morning." : hr < 18 ? "Good afternoon." : "Good evening.";
  const s = [greet], W = h.weight, tw = h.this_week, lw = h.last_week;
  if (W.trend_lb != null) {
    let t = `Your 7-day trend weight is ${hl(f1(W.trend_lb) + " lb")}`;
    if (tw.weight_avg_lb != null && lw.weight_avg_lb != null) { const d = tw.weight_avg_lb - lw.weight_avg_lb; t += `, ${d <= 0 ? "down" : "up"} ${hl(f1(Math.abs(d)) + " lb")} on the week before`; }
    s.push(t + ".");
  } else if (W.latest_lb != null) s.push(`Your last weigh-in was ${hl(f1(W.latest_lb) + " lb")} on ${esc(fmtLong(W.latest_date))}.`);
  if (W.latest_date && daysBetween(W.latest_date, h.today) >= 3) s.push(`Log a fasted weight tomorrow morning to restart the trend.`);
  const c = tw.coverage;
  const enough = c.counted >= 3;
  s.push(`Last week you fully logged food on ${hl(c.counted + " of 7", !enough)} days${enough ? `, averaging ${hl(f0(tw.kcal_avg) + " kcal")} and ${hl(f0(tw.protein_avg) + " g")} protein` : c.counted ? ", too few to average yet" : ""}.`);
  if (enough && c.weekendCounted === 0) s.push(`Neither weekend day was fully logged, so ${hl("averages likely run low", 1)}.`);
  if (enough && tw.fiber_avg != null && tw.fiber_avg < 20) s.push(`Fiber averaged ${hl(f0(tw.fiber_avg) + " g", 1)}.`);
  if (!h.phase) s.push(`Calibration starts once you've logged every day for a week, weekends included.`);
  return s.join(" ");
}
async function today(m) {
  const h = await call("/api/home"); state.home = h; shell(); m = $("#main");
  const W = h.weight, tw = h.this_week, enough = tw.coverage.counted >= 3, need = "needs 3+ fully logged days";
  const cta = h.open_issues
    ? `<a class="cta" href="#review"><span>Review ${h.open_issues} imported item${h.open_issues > 1 ? "s" : ""}<small>Typos, partial days and conflicts from your history</small></span>${ico("arrow")}</a>`
    : `<button class="cta" id="cta-w"><span>Log today's weight<small>Fasted, after the bathroom, before food</small></span>${ico("arrow")}</button>`;
  m.innerHTML = `
  <div class="head"><div><div class="eyebrow">${esc(fmtLong(h.today).toUpperCase())} · ${esc(h.phase ? h.phase.label || h.phase.kind : "NO PHASE SET")}</div><h1>Today</h1></div>
    <div class="row">${h.goal_lb ? `<span class="pill accent"><span class="dot"></span>Goal ${f1(h.goal_lb)} lb</span>` : ""}</div></div>
  <div class="grid">
    <section class="c8"><p class="note">${buildNote(h)}</p>${cta}</section>
    <section class="sec c4"><div class="sh"><h2>Calibration checklist</h2></div>
      ${["Weigh in every morning, fasted", "Log every meal in Cronometer, weekends too. Estimates are fine", "Book a physician / sports-dietitian check (bloodwork)"].map((t, i) => `<div class="item"><span class="n">${i + 1}</span><span>${esc(t)}</span></div>`).join("")}
    </section>
    <section class="c12"><div class="tiles">
      <div class="tile"><span class="lab">Weight · latest</span><span class="v">${f1(W.latest_lb)}</span><span class="s">${W.latest_date ? esc(fmtShort(W.latest_date)) : "no weigh-ins"}${W.trend_lb != null ? ` · trend ${f1(W.trend_lb)}` : ""}</span>${spark(W.spark, "var(--accent)")}</div>
      <div class="tile"><span class="lab">Calories · last week</span><span class="v">${enough ? f0(tw.kcal_avg) : "—"}</span><span class="s">${enough && tw.adherence_kcal != null ? `adherence ${f0(tw.adherence_kcal)} · ` : ""}${tw.coverage.counted}/7 full days${enough ? "" : " · " + need}</span></div>
      <div class="tile"><span class="lab">Protein · last week</span><span class="v">${enough && tw.protein_avg != null ? f0(tw.protein_avg) + " g" : "—"}</span><span class="s">${tw.protein_days_scored ? `target hit ${tw.protein_days_hit} of ${tw.protein_days_scored} days` : "no target set"}</span></div>
      <div class="tile"><span class="lab">Fiber · last week</span><span class="v">${enough && tw.fiber_avg != null ? f0(tw.fiber_avg) + " g" : "—"}</span><span class="s">${enough ? "aim for 30+ g" : need}</span></div>
    </div></section>
    <section class="sec c8"><div class="sh"><h2>Weight · 4 weeks</h2><span class="small muted">${h.forecast?.status === "ok" ? `goal likely ${esc(fmtShort(h.forecast.likely))}` : h.forecast ? esc(h.forecast.reason) : ""}</span></div><div class="chart" id="wchart"></div>
      <div class="legend"><span><i style="background:var(--accent)"></i>7-day average</span>${h.goal_lb ? `<span><i style="background:var(--good)"></i>Goal</span>` : ""}</div></section>
    <section class="sec c4"><div class="sh"><h2>Logbook</h2><a class="btn sm ghost" href="#history">All days</a></div>${h.logbook.map((d, i) => logRow(d, i === 0)).join("")}</section>
  </div>`;
  $("#cta-w")?.addEventListener("click", weightSheet);
  state.redraw = () => { const el = $("#wchart"); if (!el) return; const pts = W.spark.map((v, i) => [i, v]);
    lineChart(el, { h: 190, x0: 0, x1: pts.length - 1, aria: "Weight trend, last 4 weeks", series: [{ pts, color: css("--accent") }],
      xt: [[0, fmtShort(addDays(h.today, -27))], [pts.length - 1, "Today"]] }); };
  state.redraw();
}

// ---------------- History ----------------
async function historyPage(m) {
  const t = localToday(), range = state.histRange || "90";
  const from = range === "all" ? "2022-07-01" : addDays(t, -(+range) + 1);
  m.innerHTML = `<div class="head"><div><div class="eyebrow">WEIGHT & FOOD LOG</div><h1>History</h1></div>
    <div class="row">${[["90", "90 days"], ["365", "1 year"], ["all", "Everything"]].map(([k, l]) => `<button class="btn sm ${k === range ? "dark" : ""}" data-r="${k}">${l}</button>`).join("")}</div></div>
    <div class="grid"><section class="sec c12"><div class="sh"><h2>Weight</h2><span class="small muted">dots = weigh-ins · line = 7-day average</span></div><div class="chart" id="hchart"><p class="muted small">Loading…</p></div></section>
    <section class="sec c12"><div class="sh"><h2>Last 30 days</h2></div><div id="hlog"><p class="muted small">Loading…</p></div></section></div>`;
  m.querySelectorAll("[data-r]").forEach(b => b.addEventListener("click", () => { state.histRange = b.dataset.r; route(); }));
  const [wt, sm] = await Promise.all([call(`/api/weight?from=${from}&to=${t}`), call(`/api/summary?from=${addDays(t, -29)}&to=${t}`)]);
  const days = wt.days, many = days.length > 200;
  state.redraw = () => { const el = $("#hchart"); if (!el) return;
    lineChart(el, { h: 240, x0: 0, x1: days.length - 1, aria: "Weight history", ref: state.home?.goal_lb ?? null,
      series: [{ pts: days.map((d, i) => [i, d.lb]), dots: true, r: many ? 1.4 : 2.3, color: css("--muted") }, { pts: days.map((d, i) => [i, d.avg7_lb]), color: css("--accent") }],
      xt: [[0, fmtShort(days[0].date) + (many ? " " + days[0].date.slice(0, 4) : "")], [days.length - 1, "Today"]] }); };
  state.redraw();
  const wBy = new Map(days.map(d => [d.date, d.lb]));
  const rows = sm.days.slice().reverse().map(d => {
    const prev = [...days].reverse().find(x => x.date < d.date && x.lb != null);
    const w = wBy.get(d.date) ?? null;
    return logRow({ date: d.date, day_type: d.day_type, weight_lb: w, weight_delta_lb: w != null && prev && daysBetween(prev.date, d.date) <= 3 ? w - prev.lb : null, kcal: d.intake?.kcal ?? null,
      completeness: d.intake?.completeness ?? null, target_kcal: d.target?.kcal ?? null, protein_g: d.intake?.protein_g ?? null }, d.date === t);
  });
  $("#hlog").innerHTML = `<p class="small muted" style="margin:0 0 6px">Fully logged ${sm.coverage.counted} of ${sm.coverage.days} days${sm.weekend_bias.biased ? " · weekends are logged less often than weekdays, so averages may run low" : ""}.</p>${rows.join("")}`;
}

// ---------------- Review ----------------
const ISSUE_TEXT = { typo_suspected: "Looks like a typo", partial_day: "Partly logged day", non_numeric: "Couldn't read this value", conflict: "Two sources disagree",
  out_of_range: "Outside a believable range", unit_inferred: "Unit assumed", text_in_numeric: "Text where a number belongs" };
async function review(m) {
  const { issues } = await call("/api/issues");
  m.innerHTML = `<div class="head"><div><div class="eyebrow">IMPORTED HISTORY</div><h1>Review</h1></div></div>
    <p class="muted" style="max-width:60ch;margin-top:-6px">Nothing here changed your data automatically. Pick what's right; every choice is kept in the audit log.</p>
    <section class="sec"><div class="sh"><h2>${issues.length} to review</h2></div>
    ${issues.length ? `<div class="tablewrap"><table class="t"><tbody>${issues.map(i => `<tr id="i-${esc(i.id)}">
      <td style="width:110px" class="mono small">${esc(i.local_date ? fmtShort(i.local_date) + " " + i.local_date.slice(0, 4) : "—")}</td>
      <td><div><b>${esc(ISSUE_TEXT[i.issue] || i.issue)}</b> · ${esc(i.field)}</div><div class="small muted">${esc(i.detail || "")}${i.raw_value ? ` · recorded: ${esc(i.raw_value)}` : ""}${i.proposed_value && i.issue !== "conflict" ? ` · suggested: ${esc(i.proposed_value)}` : ""}</div>
        <div class="row" style="margin-top:8px">${i.proposed_value ? `<button class="btn sm primary" data-a="accept" data-id="${esc(i.id)}">${i.issue === "conflict" ? "Use the newer source" : i.issue === "partial_day" ? "Mark as partial" : "Use suggestion"}</button>` : ""}
        <button class="btn sm" data-a="keep" data-id="${esc(i.id)}">Keep as recorded</button><button class="btn sm ghost danger" data-a="exclude" data-id="${esc(i.id)}">Exclude</button></div></td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted">All clear.</p>`}</section>`;
  m.querySelectorAll("[data-a]").forEach(b => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await call(`/api/issues/${encodeURIComponent(b.dataset.id)}`, { method: "POST", body: { action: b.dataset.a } }); $(`#i-${CSS.escape(b.dataset.id)}`)?.remove(); toast("Saved"); if (state.home) state.home.open_issues = Math.max(0, state.home.open_issues - 1); }
    catch (e) { toast(e.message); b.disabled = false; }
  }));
}

// ---------------- Settings ----------------
async function settings(m) {
  const [{ passkeys }, goal] = await Promise.all([call("/api/auth/passkeys"), call("/api/goal")]);
  m.innerHTML = `<div class="head"><div><div class="eyebrow">ACCOUNT & DATA</div><h1>Settings</h1></div></div>
  <div class="grid">
    <section class="sec c6"><div class="sh"><h2>Goal weight</h2></div><div class="row"><input class="inp" id="goal" type="number" inputmode="decimal" step="0.5" min="90" max="400" value="${esc(goal.goal_weight_lb ?? "")}" style="max-width:140px" aria-label="Goal weight in pounds"><span class="muted">lb</span><button class="btn" id="goal-save">Save</button></div></section>
    <section class="sec c6"><div class="sh"><h2>Devices (passkeys)</h2><button class="btn sm" id="add-dev">Add a device</button></div>
      ${passkeys.map(p => `<div class="item" style="grid-template-columns:minmax(0,1fr) auto"><div><b>${esc(p.label || "Passkey")}</b><div class="small muted">added ${esc(fmtShort(p.created_at.slice(0, 10)))}${p.last_used_at ? ` · last used ${esc(fmtShort(p.last_used_at.slice(0, 10)))}` : ""}${p.backed_up ? " · synced via iCloud Keychain" : ""}</div></div>
        ${passkeys.length > 1 ? `<button class="btn sm ghost danger" data-del="${esc(p.id)}">Remove</button>` : ""}</div>`).join("")}
      <div id="newdev"></div></section>
    <section class="sec c6"><div class="sh"><h2>Your data</h2></div><p class="small muted" style="margin-top:0">Download everything HYBRID stores about you as one JSON file.</p><button class="btn" id="export">Export everything</button></section>
    <section class="sec c6"><div class="sh"><h2>Session</h2></div><div class="row"><button class="btn" id="logout">Sign out</button><button class="btn ghost danger" id="logout-all">Sign out on all devices</button></div></section>
  </div>`;
  $("#goal-save").addEventListener("click", async () => { try { await call("/api/goal", { method: "PUT", body: { goal_weight_lb: +$("#goal").value } }); toast("Goal saved"); } catch (e) { toast(e.message); } });
  $("#add-dev").addEventListener("click", async () => {
    try { const r = await call("/api/auth/setup-code", { method: "POST", body: { label: "Added from Settings" } });
      $("#newdev").innerHTML = `<div class="item" style="grid-template-columns:1fr"><div class="small">Open this link <b>on the new device</b> within 24 hours. It works once.</div>
        <input class="inp mono small" id="devlink" readonly value="${esc(r.url)}"><div class="row"><button class="btn sm" id="copy">Copy link</button></div></div>`;
      $("#copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(r.url); toast("Link copied"); } catch { $("#devlink").select(); } });
    } catch (e) { toast(e.message); } });
  m.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => { try { await call(`/api/auth/passkeys/${encodeURIComponent(b.dataset.del)}`, { method: "DELETE" }); route(); } catch (e) { toast(e.message); } }));
  $("#export").addEventListener("click", async () => {
    try { const r = await fetch("/api/export", { credentials: "same-origin" }); if (!r.ok) throw new Error("Export failed");
      const url = URL.createObjectURL(await r.blob()); const a = document.createElement("a"); a.href = url; a.download = `hybrid-export-${localToday()}.json`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { toast(e.message); } });
  $("#logout").addEventListener("click", async () => { await call("/auth/logout", { method: "POST" }); boot(); });
  $("#logout-all").addEventListener("click", async () => { await call("/api/auth/sign-out-everywhere", { method: "POST" }); boot(); });
}

// ---------------- weight sheet ----------------
function weightSheet() {
  const start = state.home?.weight?.latest_lb ?? 172;
  sheet(`<h3>Log weight</h3><div class="small muted">${esc(fmtLong(localToday()))} · morning, fasted</div>
    <div class="wnum"><button class="step" id="wm" aria-label="Minus 0.1 lb">−</button><input id="wv" type="number" inputmode="decimal" step="0.1" min="80" max="400" value="${f1(start)}" aria-label="Weight in pounds"><button class="step" id="wp" aria-label="Plus 0.1 lb">+</button></div>
    <div class="row" style="justify-content:center;margin-bottom:18px"><span class="pill">lb</span></div>
    <div class="row" style="justify-content:flex-end"><button class="btn ghost" id="wc">Cancel</button><button class="btn primary" id="ws">Save weight</button></div><p class="err" id="werr" hidden></p>`);
  const inp = $("#wv"); inp.focus(); inp.select();
  $("#wm").addEventListener("click", () => (inp.value = f1(+inp.value - 0.1)));
  $("#wp").addEventListener("click", () => (inp.value = f1(+inp.value + 0.1)));
  $("#wc").addEventListener("click", closeSheet);
  const save = async () => {
    const v = +inp.value;
    if (!(v >= 80 && v <= 400)) { $("#werr").hidden = false; $("#werr").textContent = "Enter a weight between 80 and 400 lb."; return; }
    try { const r = await call("/api/weight", { method: "POST", body: { value: v, unit: "lb", local_date: localToday() } });
      closeSheet(); toast(r.status === "corrected" ? `Updated to ${f1(r.lb)} lb (was ${f1(r.previous_lb)})` : `Saved ${f1(r.lb)} lb`); route(); }
    catch (e) { $("#werr").hidden = false; $("#werr").textContent = e.message; }
  };
  $("#ws").addEventListener("click", save);
  inp.addEventListener("keydown", e => { if (e.key === "Enter") save(); });
}

// ---------------- boot ----------------
async function boot() {
  closeSheet();
  if (location.pathname === "/setup") {
    const code = location.hash.slice(1);
    if (code) { sessionStorage.setItem("hybrid-setup", code); history.replaceState(null, "", "/setup"); }   // keep the code out of history
    const c = code || sessionStorage.getItem("hybrid-setup");
    if (c) return setupScreen(c);
  }
  try {
    const s = await call("/auth/status");
    if (s.logged_in) { if (location.pathname !== "/") history.replaceState(null, "", "/" + location.hash); return route(); }
    loginScreen(s.has_passkeys);
  } catch (e) { gate(`<p class="err">${esc(e.message)}</p>`); }
}
boot();
