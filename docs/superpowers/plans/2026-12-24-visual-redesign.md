# HYBRID Visual Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the approved black-and-white glass look, a light/dark setting, and workout-aware pictures into the live HYBRID app without losing any existing feature.

**Architecture:** The dashboard stays a no-framework ES module with one stylesheet, bundled into the Worker. New numbers come from one endpoint (`GET /api/week`) backed by pure functions in `src/analytics/today.ts`. Photos are private rows in D1 behind the owner session, never files in the repo.

**Tech Stack:** Cloudflare Workers, Hono, D1, zod, vitest; plain JS/CSS; pre-installed Playwright for browser checks (not added as a dependency).

**Spec:** `docs/superpowers/specs/2026-12-24-visual-redesign-design.md`. Visual reference: `prototype/redesign/App.dc.html`.

## Global Constraints

- Work from the commit this plan was added on. `main` is older and lacks Train.
- Never read, print or commit `private/`. Never commit or bundle a photo. Tests use synthetic data.
- Numbers are computed in tested server code, never in the browser or by the LLM. Missing data is NULL and shows as "—", never 0.
- No new MCP tool. No new runtime dependency. Do not loosen the CSP; no inline scripts.
- Colours, type and glass rules: the spec's token table and "Look" list, verbatim. Text contrast ≥ 4.5:1, tap targets ≥ 44 px, visible focus, `prefers-reduced-motion` respected.
- Everything in the spec's "Must not be lost" list still works. Keep existing element IDs and `data-*` attributes: event handlers depend on them.
- After every task: `npx vitest run` (124 existing tests stay green), `npx tsc --noEmit`, `node tools/e2e/look.cjs`.

## Review Focus

1. **No calorie target set** (likely during calibration): Today shows calories eaten and "No target set", never "0 left" or a negative number. → Task 4, Task 5
2. **No photos added, or a photo fails to load:** plain background, every control still readable, no broken-image icon. → Task 5
3. **Two workouts on one day, or a planned lift where only a run was recorded:** title lists both; past days show what happened. → Task 4
4. **Switching to dark while the phone is in light mode, then reopening:** opens dark with no white flash; "System" follows the phone again. → Task 1
5. **Logging sets with no signal, in the restyled session screen:** saves still queue and sync. → Task 6

## Files

| File | Responsibility |
|---|---|
| `public/theme.js.txt` (new) | Applies the saved theme before first paint |
| `public/today.js.txt` (new) | Today page markup from `/api/home` + `/api/week` |
| `public/photos.js.txt` (new) | Photos card in Settings: resize, black and white, upload |
| `public/app.css`, `public/app.js.txt`, `public/index.html` | Restyled shell and existing pages |
| `src/analytics/today.ts` (new) | Picture choice and calorie wording, pure |
| `src/week.ts` (new) | `GET /api/week` |
| `src/photos.ts`, `migrations/0011_photos.sql` (new) | Private photo storage |
| `tools/e2e/look.cjs`, `tools/e2e/fixtures.cjs` (new) | Browser checks against mocked, synthetic API data |

---

### Task 1: Browser check harness and light/dark setting

**Files:**
- Create: `public/theme.js.txt`, `tools/e2e/look.cjs`, `tools/e2e/fixtures.cjs`, `test/look.test.ts`
- Modify: `public/index.html`, `src/static.ts`, `src/oauth.ts:85-86`, `public/app.css:1-24`, `public/app.js.txt` (settings page, new first section)

**Interfaces:**
- Produces: `window.hybridTheme = { get(): "system"|"light"|"dark", set(mode), resolved(): "light"|"dark" }`; `<html data-theme="light|dark">`; window event `hybrid-theme` on change. Storage key `hybrid-theme`.
- Produces: `look.cjs` exports nothing; it serves `public/` on a free port, answers `/api/*` and `/auth/status` from `fixtures.cjs` (`module.exports = { routes: Record<"GET /path", object | (req) => object> }`), and runs named checks. Each check is `check(name, async page => …)`; any failure or console error exits 1. Runs at 390×844 in both themes, and once at 1280×900. Screenshots go to the folder in `LOOK_OUT`, if set.

- [ ] **Step 1:** Write `test/look.test.ts`, reading the files with `fs`:

```ts
it("theme script loads before the stylesheet and is not deferred", () => {
  expect(html.indexOf('<script src="/theme.js"></script>')).toBeGreaterThan(-1);
  expect(html.indexOf("/theme.js")).toBeLessThan(html.indexOf("/app.css"));
});
it("dark colours come from the chosen theme, not only the phone setting", () => {
  expect(css).toContain(':root[data-theme="dark"]');
  expect(css).not.toContain("prefers-color-scheme");
});
it("serves /theme.js without login", async () => {
  const r = await app.request("/theme.js", {}, env);
  expect(r.status).toBe(200); expect(r.headers.get("Content-Type")).toContain("text/javascript");
});
```

- [ ] **Step 2:** Run `npx vitest run test/look.test.ts`. Expected: 3 failures.
- [ ] **Step 3:** Implement `theme.js.txt` as a classic script. `localStorage` access is wrapped in try/catch and falls back to `system`. In `system` it follows `matchMedia` changes live. It also sets one `<meta name="theme-color">` to `#FFFFFF` or `#000000` (replace the two in `index.html`).
- [ ] **Step 4:** Add `/theme.js` to `src/static.ts` and to the consent page head in `src/oauth.ts`. Replace the token blocks in `app.css` with the spec's table plus `--glass`, `--glass-shadow` (copy both values from the prototype's `--g` and `--gs`) and `--accent-fill`. Keep the old names `--ink`, `--surface`, `--surface-2`, `--faint`, `--line-2`, `--accent-ink`, `--accent-soft`, `--grid`, `--hl` as aliases so unrestyled pages stay readable.
- [ ] **Step 5:** Add "Appearance" as the first Settings section: `.seg` with `data-theme-set="system|light|dark"` and `aria-pressed`. Charts call `state.redraw?.()` on `hybrid-theme`.
- [ ] **Step 6:** Write the harness and these checks: every one of the six routes renders with no console error and no sideways scroll; choosing Dark with a light phone sets `data-theme="dark"`, survives a reload, and is already set at `DOMContentLoaded`; choosing System follows `page.emulateMedia`.
- [ ] **Step 7:** Run all three commands from Global Constraints. Expected: all pass.
- [ ] **Step 8:** Commit: `Appearance setting: System, Light or Dark; browser check harness`

### Task 2: New shell, type and shared controls

**Files:** Modify: `public/index.html` (font link), `public/app.css` (shell, type, controls, sheet, toast, auth), `public/app.js.txt` (`shell()`, eyebrow markup). Test: `tools/e2e/look.cjs`

**Interfaces:**
- Produces: CSS classes `.glass`, `.big` (weight 300, letter-spacing −.06em, line-height .9), `.seg`, `.switch`, `.btn.primary` (fill `--fg`, text `--bg`), `.fab` (fill `--accent-fill`, white text). Later tasks use these and add no new button styles.

- [ ] **Step 1:** Add failing checks: tab labels are exactly `Today, Train, History, Coach, Review, Settings` in that order; the tab bar's computed `backdrop-filter` is not `none`; every visible button, link, input and select is ≥ 44 px tall on all six routes; at 1280 px the sidebar shows and the tab bar does not; the Review badge still shows with open issues.
- [ ] **Step 2:** Run `node tools/e2e/look.cjs`. Expected: the glass and 44 px checks fail.
- [ ] **Step 3:** Load Geist from Google Fonts in place of Inter Tight and JetBrains Mono (the CSP already allows it). Set `--f-mono` to the body font with `tabular-nums`.
- [ ] **Step 4:** Restyle to the reference: floating tab bar inset 10 px above the safe area, radius 33 px, selected tab on `--sel`; + Weight pill 98 px above the bottom. `main` gets 170 px bottom padding so neither covers the last row. Keep the sidebar at ≥ 900 px.
- [ ] **Step 5:** Drop uppercase and letter-spaced labels: `.eyebrow` becomes a normal muted line under the `h1`; `h2` is 17 px / 600.
- [ ] **Step 6:** Restyle sheets, toast and the Face ID sign-in and setup screens with the same tokens. Under `prefers-reduced-transparency`, or where `backdrop-filter` is unsupported, `.glass` uses solid `--bg`.
- [ ] **Step 7:** Run all checks. Expected: pass. Commit: `New shell: glass tab bar, Geist, black and white controls`

### Task 3: Private photos

**Files:** Create: `migrations/0011_photos.sql`, `src/photos.ts`, `public/photos.js.txt`, `test/photos.test.ts`. Modify: `src/index.ts`, `src/static.ts`, `public/app.js.txt` (settings)

**Interfaces:**
- Produces: table `photo(slot TEXT, variant TEXT, mime TEXT, data_b64 TEXT, updated_at TEXT, PRIMARY KEY(slot, variant))`, with CHECKs `slot IN ('lift','run','other','rest','coach')` and `variant IN ('any','dark')`. Base64 text avoids D1 and test-shim differences in how blobs are returned.
- Produces: `GET /api/photos` → `{ photos: { slot, variant, url }[] }` where `url` is `/api/photos/<slot>/<variant>?v=<updated_at>`; `GET`, `PUT` (raw image body) and `DELETE /api/photos/:slot/:variant`.
- Produces: `photosCard(el, { toast })` and `photoUrl(photos, slot, theme): string | null` from `/photos.js`; dark falls back to `any`.

- [ ] **Step 1:** Write failing tests in `test/photos.test.ts`:
  - `GET` list and image, `PUT` and `DELETE` return 401 without login
  - PUT then GET returns identical bytes, the right `Content-Type`, and `Cache-Control: private, max-age=31536000, immutable`
  - PUT of HTML or SVG bytes labelled `image/jpeg` returns 415 (check JPEG and WebP magic bytes, ignore the claimed type)
  - PUT over 1,000,000 bytes returns 413; unknown slot returns 404
  - PUT twice keeps one row and changes `url`; DELETE then GET returns 404
  - no MCP tool name contains `photo`, and `/api/export` has no `photo` table
- [ ] **Step 2:** Run `npx vitest run test/photos.test.ts`. Expected: fail.
- [ ] **Step 3:** Implement the migration and `src/photos.ts`; mount at `/api/photos` behind the existing `/api/*` guard. Run the tests. Expected: pass.
- [ ] **Step 4:** Build the Settings card "Photos": five rows (Lift, Run, Other workout, Rest, Coach) with thumbnail, Add/Replace, Remove, and "Add a dark version". Before upload the phone scales the image to at most 1170 px wide, converts it to grayscale on a canvas, and saves JPEG at quality 0.85, stepping down to 0.6 if over 900 KB. No other edits. Re-encoding also strips location data. Send with `fetch` and `X-Hybrid: 1`.
- [ ] **Step 5:** Add a browser check: choosing a generated colour PNG sends a JPEG under 1,000,000 bytes whose pixels are gray, and a failed upload shows its message and keeps the old picture.
- [ ] **Step 6:** Run all checks. Commit: `Private photos: stored for the signed-in owner, black and white on the phone`

### Task 4: Week data for Today

**Files:** Create: `src/analytics/today.ts`, `src/week.ts`, `test/week.test.ts`. Modify: `src/index.ts`, `src/training.ts` (export `family`), `src/api.ts` (export `NON_TRAINING`, `planOn`)

**Interfaces:**
- Consumes: `dayTypeOverrides`, `sessionsOn`, `loadTargetVersions`, `effectiveWeights`, `A.targetFor`, `A.dayTypeFor`.
- Produces:

```ts
export type Picture = "lift" | "run" | "other" | "rest";
export type When = "past" | "today" | "future";
export function pictureFor(when: When, planned: { kind: "lift"|"run"|"cond"; status: string }[], recorded: Picture[]): Picture;
export function kcalLine(when: When, kcal: number | null, target: number | null, completeness: string | null):
  { value: number | null; caption: string; sub: string; pct: number | null };
```

- Produces `GET /api/week` → `{ today, days: Day[7] }`, Monday to Sunday of the current week in the owner's time zone. `Day = { date, when, title, picture, day_type, sessions: { id, title, kind, status }[], kcal: ReturnType<typeof kcalLine>, protein_g, protein_target_g, recovery, sleep_hours, hrv_ms, rhr, weight_lb }`. Anything unknown is `null`.

- [ ] **Step 1:** Write failing unit tests:

```ts
expect(pictureFor("today", [{ kind: "lift", status: "planned" }], ["run"])).toBe("lift");
expect(pictureFor("past", [{ kind: "lift", status: "planned" }], ["run"])).toBe("run");
expect(pictureFor("past", [{ kind: "lift", status: "done" }], [])).toBe("lift");
expect(pictureFor("today", [{ kind: "lift", status: "skipped" }], [])).toBe("rest");
expect(pictureFor("future", [{ kind: "run", status: "planned" }, { kind: "lift", status: "planned" }], [])).toBe("lift");
expect(pictureFor("future", [{ kind: "cond", status: "planned" }], [])).toBe("other");
expect(kcalLine("today", 1450, 2300, "provisional")).toEqual({ value: 850, caption: "kcal left", sub: "1,450 eaten", pct: 63 });
expect(kcalLine("today", 2450, 2300, "provisional")).toMatchObject({ value: 150, caption: "kcal over" });
expect(kcalLine("today", 1450, null, "provisional")).toEqual({ value: 1450, caption: "kcal eaten", sub: "No target set", pct: null });
expect(kcalLine("past", null, 2300, null)).toMatchObject({ value: null, caption: "No food logged", pct: null });
expect(kcalLine("past", 900, 2300, "partial")).toMatchObject({ value: 900, sub: "Partly logged" });
expect(kcalLine("future", null, null, null)).toEqual({ value: null, caption: "kcal target", sub: "No target set", pct: null });
```

  Order when several apply: lift, run, other, rest. If today has nothing planned, use what was recorded. The remaining wording is the spec's calorie table.
- [ ] **Step 2:** Write failing API tests with the block setup from `test/training.test.ts` (Tuesday of week 2): login required; seven days, Monday first; moving Thursday's deadlift to Friday makes Thursday `rest` with a rest target and Friday's title list both workouts joined by " and "; a WHOOP walk alone never counts as a workout; with no training block all days return without error; no food logged gives `null`, not 0. Repeat the week boundary at 11:30 PM Sunday New York time.
- [ ] **Step 3:** Run `npx vitest run test/week.test.ts`. Expected: fail. Implement both files; titles show " · " as ", ". Use one date-range query per table and add a `from, to` range version of `sessionsOn`, rather than seven calls. Run again. Expected: pass.
- [ ] **Step 4:** Commit: `Week view data: picture, title and calories for each day`

### Task 5: Today screen

**Files:** Create: `public/today.js.txt`. Modify: `src/static.ts`, `public/app.js.txt` (`today()` delegates), `public/app.css`, `tools/e2e/*`

**Interfaces:**
- Consumes: `GET /api/week`, `GET /api/home`, `GET /api/photos`, `photoUrl()`, `hybridTheme`; from `app.js`, passed in: `{ call, esc, sessionSheet, weightSheet, daySheet, buildNote, logRow, lineChart }`.
- Produces: `todayPage(m, deps): Promise<void>`.

- [ ] **Step 1:** Add failing browser checks:
  - Today shows the day's title, 850, "kcal left"; tapping the title of a lift opens that session, and a run opens Train with that card expanded
  - tapping another day changes title, number and picture `src`
  - no target: the page shows "No target set" and no "left"
  - no photos, and separately a photo URL that returns 404: no `<img>` remains, title and numbers visible
  - the sun/moon button flips the theme and Settings shows the matching choice
  - moving today's workout in Train, then returning, changes title and picture
  - coach's note, checklist, all six tiles, weight chart and logbook are present below the panel
  - the orange plus opens the weight sheet; the + Weight pill is hidden on Today only
- [ ] **Step 2:** Run `node tools/e2e/look.cjs`. Expected: these fail.
- [ ] **Step 3:** Build the first screen from the prototype's Today markup. The picture is full width, top-aligned, 488 px tall for `lift` and full height for the others, and sits behind the glass panel. Remove the `<img>` on `error`. Put the existing Today content below in the same order. Tapping protein, recovery or weight opens `daySheet(date)` for today and past days.
- [ ] **Step 4:** Count the number up over 450 ms when the day changes; skip it under `prefers-reduced-motion`.
- [ ] **Step 5:** Run all checks. Commit: `Today: picture, week strip and one number`

### Task 6: Train in the new look

**Files:** Modify: `public/app.css` (Train section), `public/app.js.txt` (markup only in `trainPage`, `tCard`, `runBody`, `sessionSheet`, `mainBlock`, `workBlock`, `trainBlock`, `trainProgram`). Test: `tools/e2e/look.cjs`

**Interfaces:** Consumes Task 2's classes. Keeps every existing function name, ID, `data-*` attribute and API call.

- [ ] **Step 1:** Before restyling, write checks for current behaviour and confirm they pass: switch week and Week/Block/Program; F45 on and off; lb/kg; touch hold 400 ms, drag Thursday to Friday, then Undo; "Move to" inside a session; type a top set and see the save request; tap ✓ to log as prescribed; warm-ups open; superset shows A1/A2; short-on-time; low-recovery banner; add, edit and remove an exercise; finisher; finish, skip and reopen; save miles by hand; WHOOP zones on a run; add and delete a "Plan around" event.
- [ ] **Step 2:** Add the offline check: with the set request aborted, a typed set shows "No signal. Saved on this phone, will sync." and is sent once after the `online` event.
- [ ] **Step 3:** Run them. Expected: all pass on the old look. Commit: `Browser checks for Train before the restyle`
- [ ] **Step 4:** Restyle to the prototype: soft gray workout cards, today's card inverted, done cards with a check, week picker pills, set rows with 44 px boxes and round check buttons, session page with Back. Zones and warnings keep their colours. The dragged card uses `.glass`.
- [ ] **Step 5:** Add a check that the last workout and the Finish button can be scrolled clear of the tab bar and + Weight. Run all checks. Expected: every Step 1 check still passes. Commit: `Train in the new look`

### Task 7: History, Coach, Review and Settings

**Files:** Modify: `public/app.js.txt`, `public/app.css`. Test: `tools/e2e/look.cjs`

- [ ] **Step 1:** Write behaviour checks on the current pages and confirm they pass: History ranges 90 days / 1 year / Everything and opening a day; Coach approve calls the Face ID step before `/approve` and a cancelled Face ID changes nothing; reject sends the note; priorities toggle; Review accept, keep, exclude and mark all; Settings phase, targets check, goal, notifications, connector, Shortcut, WHOOP, export and sign out all present.
- [ ] **Step 2:** Restyle. History leads with the latest weight as `.big`, then the chart and rows. Coach uses the `coach` photo as a header if there is one, with the first pending proposal in a glass panel over it; proposed calories are the big number and the full targets table, rationale and safety warnings stay visible above the Approve button. Review and Settings become plain rows.
- [ ] **Step 3:** Run all checks. Commit: `History, Coach, Review and Settings in the new look`

### Task 8: Accessibility, security review and docs

**Files:** Modify: `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/SECURITY.md`, `docs/TEST_PLAN.md`, `CHANGELOG.md`, `public/manifest.webmanifest`, `public/app.css`

- [ ] **Step 1:** Add contrast checks: measured text on glass is ≥ 4.5:1 over an all-white and an all-black test photo, in both themes. If one fails, raise the glass opacity, not the text weight.
- [ ] **Step 2:** Remove the old token aliases that nothing uses. Set the manifest colours to `#FFFFFF`.
- [ ] **Step 3:** Security review of the diff, confirming: photos need login, only JPEG/WebP are stored, no photo or personal data is in the repo (`git diff --stat origin/main -- '*.jpg' '*.webp' '*.png'` shows nothing new), CSP unchanged, no new MCP tool.
- [ ] **Step 4:** Record D-043 (this look replaces D-024) and D-044 (photos in D1 behind login, left out of the export and connector, because the repo and static files are public). Update the other docs and the changelog.
- [ ] **Step 5:** Run all checks. Commit: `Docs: redesign decisions, photo storage and test plan`

### Task 9: Owner demo and release

- [ ] **Step 1:** Send the owner screenshots of all six tabs in both themes, taken with synthetic data. Stop until the owner says to release.
- [ ] **Step 2:** Fetch `claude/peaceful-wright-wpj1oh` (the branch the live app was last built from). If it has moved past `a264190`, merge it and rerun all checks, so the release does not undo newer work.
- [ ] **Step 3:** Back up the live database to session storage only: `npx wrangler d1 export hybrid --remote --output <scratch path>`. Note the current version: `npx wrangler deployments list`.
- [ ] **Step 4:** `npx wrangler d1 migrations apply hybrid --remote` (adds one table), then `npx wrangler deploy`.
- [ ] **Step 5:** Check: `/health` is 200, `/theme.js` is 200, `/api/photos` and `/api/week` are 401 without login.
- [ ] **Step 6:** Owner checks on the iPhone: Face ID sign-in, adding photos, hold-to-drag, logging a set, light/dark, reopening from the Home Screen.
- [ ] **Step 7:** If anything is wrong: `npx wrangler rollback <previous version id>`. The new table is unused by the old version, so no data needs undoing.
