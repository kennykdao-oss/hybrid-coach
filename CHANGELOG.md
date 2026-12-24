# Changelog
## Unreleased · New look (D-043, D-044)
- White or black with one orange, glass tab bar and panels, one big number per page. **Appearance** in Settings: System, Light or Dark; also a sun/moon button on Today.
- **Today** opens with a picture matching the day's workout, calories left, protein, recovery, weight and the week. Moving a workout changes its picture. Tap the workout to log it.
- **Pictures** in Settings: add your own for lifting, running, other workouts, rest days and Coach. Made black and white on the phone, visible only when signed in.
- Train, History, Coach, Review and Settings restyled; every feature kept. Buttons are at least 44 px and text contrast at least 4.5:1.
- Migration `0011_photos.sql`; API `/api/week` and `/api/photos` (owner only). No new connector tools.

## Unreleased · Training tracker (D-039)
- New **Train** page:
  - Week calendar: hold a session and drag it to another day (or use "Move to"), with Undo. The day's training/rest macros follow the schedule.
  - Lift logging: prescribed sets × reps @ RPE, a suggested top set from last week's top set and RPE, back-offs at 90% of today's top set, optional warm-ups, tap ✓ to log as prescribed.
  - Session options: short-on-time and low-recovery versions, skip a main lift for a day.
  - Add, edit or remove exercises for this session or this and later weeks, with Undo.
  - Run and F45 cards expand to show WHOOP distance, time, pace, heart rate, zones and strain.
  - F45 switch per week, Block view (top sets, sessions done, mileage, locked 60% deload loads), "Plan around" events that flag colliding sessions, Program view, lb/kg toggle.
  - Set saves are queued on the phone when there is no signal.
- Migration `0008_training.sql`: blocks, weeks, sessions, logged sets, exercise changes. Included in the data export.
- API `/api/training/*` (owner only); computations in `src/analytics/training.ts`. No new MCP tools yet.
- Weekly check-in now covers training (D-040):
  - New read-only connector tool `get_training`: sessions done, moved or skipped; top set vs target RPE; runs vs the heart-rate cap; exercise changes; the next 3 weeks against holidays and trips; block review due.
  - Coaching instructions v0.3 add a training step, a look-ahead step and the end-of-block review.
  - The HYBRID Coach page uses the new tool and adds a "Plan my training weeks" prompt.
- Supersets (D-042): exercises in a superset show together (A1/A2), each with its own weight and reps boxes. Pair any two exercises with "Superset with" when adding or editing. Upper A's curl + pushdown superset is now two exercises (migration `0010_supersets.sql` updates existing blocks).
- Phone notifications (D-041). Turn them on in Settings → Notifications from the Home Screen app.
  - Weekly check-in: Sunday 11 AM, plus a 6 PM follow-up only if you haven't done it.
  - Training-day morning: 7 AM, with today's session and your recovery if it's low.
  - Evening log reminder: 8 PM, only if today's session isn't marked done.
  - Each reminder can be turned off or moved, and you can send a test.
  - Web Push with end-to-end encrypted payloads; no new service or secret. Migration `0009_notifications.sql`; hourly cron.
- Tests: 124 server tests (47 new) + browser E2E on an iPhone viewport (start block, log, add/undo/remove exercise, touch drag + undo, low recovery, WHOOP run, F45 switch, events, kg toggle).

## Training tracker prototype
- `prototype/training/index.html`: clickable phone prototype (synthetic data) of the training tracker: week calendar with press-and-hold drag to move sessions, lift logging (prescribed sets × reps @ RPE, optional warm-ups, back-offs from the day's top set, tap ✓ to log as prescribed, short-on-time and low-recovery versions), run cards with WHOOP metrics, block view with top-set progression, mileage and 60% deload, lb/kg toggle. See D-039.
- Prototype: add / edit / remove exercises (this session or this and later weeks; renames start a fresh history), skip a main lift for a day, "Plan around" events that flag colliding sessions, heart-rate-cap easy runs, empty log by default with a sample-data preview.

## 0.5.2: 2026-12-07 · Phase & targets
- Settings → Phase & targets: choose cut, maintenance, build, calibration or travel with a start date (ends the previous phase; audited). See current targets; set them yourself with a Check step (kcal + safety check). New `GET/PUT /api/phase`, `POST /api/targets/check`. Tests: 77.

## 0.5.0: 2026-12-01 · Claude coaching
- HYBRID is now a Claude connector: OAuth 2.1 with Face ID consent, MCP endpoint with 9 read tools and 5 propose/record tools (no approve/delete/settings tools).
- Server-side safety check on every proposal (protein, fat, carb and calorie floors; no back-to-back cuts).
- Coach screen: pending proposals (now vs proposed), approve with Face ID or reject, weekly priorities, latest summary, decision journal.
- Settings → Claude connector: setup steps, connected clients, disconnect.
- HYBRID Coach page in Claude (private artifact): live 7-day strip, chat with the coach, weekly check-in; proposals link to HYBRID → Coach.
- Coaching instructions updated to the real tool names. Tests: 74 server tests + browser E2E (consent → proposal → approval).

## 0.4.0: 2026-11-30 · iPhone Shortcut (Apple Health)
- `POST /ingest/shortcut`: receives daily calories, protein, carbs, fat, fiber and water from an iOS Shortcut. Lenient parsing (ISO or locale dates, `2,450`, `64,5`, kJ/mg/oz/L/fl oz/cups), unknown lines reported back, never guessed.
- Write-only device keys: create (shown once), list, revoke in Settings → iPhone Shortcut, with a preview of the last data received.
- Tests: 61 server tests.

## 0.3.0: 2026-11-30 · WHOOP
- WHOOP v2 integration: guided app setup in Settings, OAuth connect, encrypted credentials and tokens, automatic refresh, nightly + morning sync, one-click history import.
- Today: recovery and sleep tiles (vs your 90-day baseline), recovery line in the coach's note; Logbook shows recovery, sleep, strain and workouts.
- Review queue: "Mark all as reviewed".
- Scheduled jobs live (≈ 23:00 and 06:30 ET). Tests: 57 server tests.

## 0.2.0: 2026-11-30 · Login + dashboard v1
- Passkey (Face ID / Touch ID) login with one-time setup links; sessions; CSRF header; security headers.
- Dashboard v1 in the Logbook design: Today, History (90 days / 1 year / everything), Review queue, Settings (devices, goal, export, sign out), quick weight log. Installable to the iPhone home screen.
- `/api/home` aggregate for the Today screen.
- Tests: 42 server tests; end-to-end browser test with a virtual authenticator.

## 0.1.2: 2026-11-30 · Infrastructure
- Remote D1 database created in the owner's Cloudflare account; schema applied. Nothing deployed yet.

## 0.1.1: 2026-11-30 · Design direction
- Prototype restyled to the chosen Logbook look with a Coach's Note home screen (D-024). Light by default with a dark mode; the PRD's dark-first preference is now a theme option.

## 0.1.0: 2026-11-30 · Phase 2 (data foundation), part 1
- Cloudflare Worker (Hono + Zod) with D1 schema `migrations/0001_init.sql`.
- `/ingest/batch`: idempotent, chunked, audited ingestion with a cross-source conflict policy and an import review queue.
- API: weight entry and correction, weight history with 7-day average, daily summary (day-correct targets, adherence, coverage, weekend-bias check), goal forecast, maintenance estimate with safety gates, goal/targets/training plan/day overrides, import issue resolution, full JSON export.
- Analytics core (`src/analytics/`): pure, unit-tested.
- Local import CLI (`python3 -m tools.hybrid_import`) for the PHAMISHED workbook, Cronometer Daily Summary CSV, and a private profile seed.
- Tests: 31 server tests (vitest + node:sqlite D1 shim), 6 importer tests (pytest); synthetic fixtures only.
- Verified end-to-end on real data in the local Workers runtime: 271 Cronometer days + 5,961 workbook records; 26 conflicts and 28 data-quality items queued for review; re-imports are no-ops.
## 0.0.1: 2026-11-30 · Phase 0
- Requirements assessment, historical audit (private), feasibility matrix, architecture, data model, security design, coaching instructions, example session, roadmap, test plan.
- Interactive prototype (synthetic data).
- Source files preserved read-only; probe scripts in `tools/spikes/`.
