# Integrations & Technical Feasibility (Deliverable 3)

Researched 2026-11-29 against current public documentation. **Legend:**
✅ confirmed in official docs · 🧪 plausible, must be tested on your devices/accounts · ⚠ limitation · ❌ not available or not permitted.
Nothing below has been tested against your real accounts yet. That happens in Phase 3.

## Feasibility matrix

| Source | Officially supported method | Metrics | Auth | Automation | Platform limits | Recurring cost | Fallback | Tested vs. assumed |
|---|---|---|---|---|---|---|---|---|
| **Cronometer** | ❌ No public/personal API (partner-only: Everfit, Practice Better, etc.). ✅ CSV export (Daily Summary, Servings, Exercises, Biometrics, Notes). ✅ Writes to Apple Health ("13 nutrients" + other metrics) | Via CSV: all 60+ nutrients incl. kcal, P/C/F, fiber (sol/insol), water, sat fat, sodium, per meal group. Via Apple Health: subset. Exact 13 to be verified | Cronometer login (you); Apple Health permission | 🧪 Indirect: Cronometer → Apple Health → Shortcut → HYBRID. CSV is manual (≈30 s/week on the Mac) | Forum reports of intermittent Health sync (fiber/carbs missing on some days) | $0 (Gold not required for CSV/Health) | Weekly CSV upload; import is idempotent and fills gaps | CSV format **tested** on your export. Health field list **assumed** |
| Cronometer ↔ ChatGPT/Claude | ❌ No official Cronometer ChatGPT or Claude integration found. Third-party "Cronometer MCP" servers are **reverse-engineered** (unofficial endpoints) | — | — | — | Unofficial use risks your account and breaks without notice | — | Not used (per PRD) | Searched; none official |
| **WHOOP** | ✅ WHOOP Developer Platform, API v2 (v1 retired), OAuth 2.0 authorization-code flow + refresh tokens | Cycles (day strain, kJ), Recovery (score, HRV RMSSD, RHR, SpO₂, skin temp), Sleep (stages, performance %, efficiency, need, debt components), Workouts (sport, start/end, strain, avg/max HR, zone durations, kJ, distance), Body measurements, Profile | OAuth scopes per category (`read:recovery`, `read:sleep`, `read:cycles`, `read:workout`, `read:profile`, `read:body_measurement`) + `offline` for refresh | ✅ Fully server-side; no phone needed. Nightly + morning poll. Webhooks available (v2: sleep/workout/recovery *updated*/deleted; none for cycles) | New apps run in **Sandbox tier (≤10 members)**, fine for 1 user. Rate limits ~100/min, 10k/day (third-party summary; verify). Recovery can be unscored/pending | $0 | WHOOP app CSV export (manual) | Docs **confirmed**; your app registration **not yet done** |
| **Apple Health / Watch** | ✅ HealthKit is on-device only; no web/cloud API. ✅ Shortcuts "Find Health Samples" can read samples. ✅ Personal automations can run without confirmation | Steps, active energy, workouts (type, duration, distance, avg HR), heart rate, body mass, dietary energy/protein/carbs/fat/fiber/water (whatever Cronometer writes) | On-device permission per data type for Shortcuts | 🧪 **Only when the iPhone is unlocked**: Health data is encrypted while locked, and Health actions in automations fail with "Protected health data is inaccessible". Triggers: *App opened* (Cronometer, WHOOP), *Time of day 7:30*, manual *Sync now* | iOS automation reliability varies by version. Shortcut must POST to HTTPS with a device token | $0 | (a) Health Auto Export Premium ~$24.99 lifetime (**paid: requires approval**). (b) Full Health export.zip (manual, for backfill) | Constraint **confirmed** by Apple docs and forum reports; workflow **to be tested** |
| **Smart scale** | Depends on brand. Many (Withings, Renpho, Eufy, Garmin) write to Apple Health | Body mass (± body fat %) | Manufacturer app | 🧪 If the scale writes to Apple Health, weight flows through the same Shortcut | — | $0 | Manual entry in the dashboard or the iOS "Log weight" Shortcut (< 10 s) | **Need brand/model (Q3)** |
| **Historical workbook** | Local file | All workbook data (see audit) | — | One-off + repeatable local import | Parsing is CPU-heavy, so it runs on the Mac, not in a Worker | $0 | — | **Tested**: structure fully parsed (1,596 days) |
| **Training spreadsheets** | Optional upload (xlsx/csv) | Sets, reps, load → e1RM trends only when columns exist | — | Manual, on demand | Formats vary, so a column-mapping step is needed | $0 | Weekly "top set" in check-in | Not started (post-MVP) |
| **Claude: custom connector (remote MCP)** | ✅ Custom connectors on Free/Pro/Max/Team/Enterprise. Added on web/Desktop; usable in the mobile apps. **Calls originate from Anthropic's cloud**, so the server must be publicly reachable over HTTPS | Any tools/resources HYBRID exposes | OAuth 2.1 (MCP auth spec) | ✅ On-demand during conversations | Server must be public internet on a standard port. Mobile *setup* is beta; set up on web/Desktop | $0 (included in plan) | Local MCP (Desktop only) or "copy report" export | Docs **confirmed**; your plan **unknown (Q5)** |
| **Claude: local MCP / Desktop extension** | ✅ Claude Desktop supports local MCP servers | Same tools | Local | Only while the Mac is on | Not available on Claude mobile/web | $0 | — | Not recommended as primary |
| **Claude: scheduled tasks** | ✅ Paid plans. Runs a stored prompt on a schedule with connectors; cloud tasks run with the computer off | Can call HYBRID MCP read tools + `save_weekly_draft` | Your Claude account | 🧪 Sun 18:30 ET: pre-draft the weekly report | Counts against plan usage. Product surface naming varies (Cowork / Claude Code) | $0 (plan usage) | HYBRID builds the deterministic report itself + email reminder | Docs **confirmed**; your plan to test |
| **Claude artifacts** | ✅ Artifacts can call MCP connectors on view (paid plans). Connector-backed artifacts can't be shared publicly | Dashboard-style views inside Claude | Viewer's own connector auth | Live on open | Paid plan; no public sharing (good for privacy) | $0 | The HYBRID PWA dashboard | Optional, post-MVP |
| **Hosting: Cloudflare Workers + D1 + R2** | ✅ Free plan: 100k requests/day, **5 cron triggers**, 10 ms CPU per invocation (I/O wait not counted), D1 free with daily row-read/write caps (**enforced since 2026-09-01**), R2 free 10 GB | — | Cloudflare account (passkey 2FA) | ✅ Cron Triggers are real server-side schedules (UTC; ET handled in code) | Cron CPU 10 ms on Free (docs inconsistent; design for 10 ms) | $0 | Mac launchd + SQLite (Option A) | Docs **confirmed** |
| **Auth: Cloudflare Access** | ✅ Zero Trust Free ≤ 50 users; protect a Worker route | — | Email OTP or passkey via IdP | — | Must exclude `/mcp` + `/ingest` routes (own auth) | $0 | Built-in passkey (WebAuthn) login | Docs **confirmed** |
| **Alternative: Supabase free** | Postgres + auth + edge functions | — | — | pg_cron available | **Pauses after 1 week of low activity**; 2 free projects | $0 | — | Rejected as primary (pausing + more moving parts) |
| **Notifications** | ✅ Cloudflare Email Routing → send to *your verified* address from a Worker. In-app notification center | — | — | ✅ | One recipient (you) is fine | $0 | Shortcut-based local notification on next sync | To test |

## What runs automatically vs. what needs you

| Fully automatic (no action) | Automatic **when you unlock / open an app** | Manual (by design or fallback) |
|---|---|---|
| WHOOP recovery, sleep, strain, workouts (23:00 + 07:30 ET) | Apple steps, workouts, distance, active energy | Food logging in Cronometer (as today) |
| Trend, adherence and alert recalculation | Cronometer nutrition via Apple Health (core macros, 🧪 fiber/water) | Weekly Cronometer CSV upload *if* Health is missing fiber/water (~30 s) |
| Weekly report data pack (Sun 18:00 ET) | Weight, if the scale writes to Health | Weight entry if the scale doesn't sync (< 10 s) |
| Claude scheduled draft (🧪) | | Opening the Sunday conversation in Claude |
| Nightly backup to R2 | | Approving / rejecting proposals in the dashboard |
| Email reminders and alerts | | Optional training-spreadsheet upload |

## Explicitly not used
- Unofficial Cronometer endpoints, credential storage or scraping.
- Automating Claude's consumer chat UI.
- Anthropic API keys (HYBRID itself makes **no LLM calls**; all AI work happens inside your Claude plan).
- Any paid tier, unless you approve it (Health Auto Export is the only paid candidate).

## Sources
- Cronometer API (forum): https://forums.cronometer.com/discussion/3365/any-chance-a-public-api-for-cronometer-will-be-available
- Cronometer + Apple Health: https://cronometer.com/blog/apple-health · fiber sync report: https://forums.cronometer.com/discussion/5372/cronometer-not-sending-fiber-carbs-and-dietary-sugar-to-apple-health
- Cronometer & ChatGPT: https://cronometer.com/blog/why-you-shouldnt-rely-on-chatgpt-alone-to-track-your-nutrition
- WHOOP OAuth: https://developer.whoop.com/docs/developing/oauth · API: https://developer.whoop.com/api/ · Webhooks: https://developer.whoop.com/docs/developing/webhooks/ · v1→v2: https://developer.whoop.com/docs/developing/v1-v2-migration · App tiers: https://developer.whoop.com/docs/developing/app-approval
- Apple Health encryption when locked: https://support.apple.com/en-asia/guide/iphone/iphe103f5a3e/14.0/ios · locked-device failure: https://talk.automators.fm/t/get-workouts-from-health-not-working-when-iphone-locked/13100
- Health Auto Export: https://apps.apple.com/us/app/health-auto-export-to-csv/id1115567069
- Claude custom connectors: https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
- Claude scheduled tasks: https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork · https://code.claude.com/docs/en/desktop-scheduled-tasks
- Claude artifacts + connectors: https://code.claude.com/docs/en/artifacts
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits · D1 pricing: https://developers.cloudflare.com/d1/platform/pricing/ · D1 enforcement: https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/
- Cloudflare Access for Workers: https://developers.cloudflare.com/workers/configuration/cloudflare-access/ · Zero Trust plans: https://www.cloudflare.com/plans/sase-zero-trust.md
- Cloudflare remote MCP + OAuth: https://blog.cloudflare.com/remote-model-context-protocol-servers-mcp/
- Supabase pausing: https://supabase.com/docs/guides/platform/free-project-pausing

## iPhone Shortcut "HYBRID Sync" (as built and verified, D-032)
Sends daily nutrition totals that Cronometer writes to Apple Health. One line per metric per day, e.g. `kcal;2026-11-30T07:26:00-05:00;1453.1 Cal;Cal`.
1. Settings → iPhone Shortcut → **Create Shortcut key** (shown once).
2. New Shortcut "Hybrid Sync":
   - **Date** (Current Date) → **Adjust Date** subtract 2 days → **Adjust Date** Get Start of Day → **Set Variable** `Since`.
   - For each of Dietary Calories/Energy (`kcal`), Protein, Carbohydrates (`carbs`), Total Fat (`fat`), Fiber, Water:
     **Find Health Samples**: Type is …, Start Date **is between** `Since` and a far-future date (e.g. 2035), Group by **Day**, **Fill Missing off** (otherwise empty days arrive as 0) →
     **Repeat with Each** (input must be the Find directly above it) → **Text** `kcal;[Repeat Item › Start Date];[Repeat Item];[Repeat Item › Unit]` → **Add to Variable** `Lines` (input must be the Text directly above it) → End Repeat.
   - **Combine Text** `Lines` with New Lines → **Get Contents of URL** `https://<worker>/ingest/shortcut`, POST, header `Authorization: Bearer <key>`, Request Body **JSON** with field `text` = Combined Text → **Show Result** (while testing).
3. Run once by hand, choose **Always Allow**; the result should show `"rejected": []`.
4. Automation → App → Cronometer → **Is Closed** → Run Immediately → Hybrid Sync.

Lessons from the first build: a File or Form body never reached the Worker (iOS reported "network connection lost"); JSON works. Duplicated loops keep pointing at the original Find/Text — the receiver rejects lines whose unit doesn't fit the metric (protein in "Cal"), counts identical lines once, and refuses implausible daily totals, so wiring mistakes show up in `rejected` instead of corrupting data. Re-sending is harmless: identical payloads are skipped, changed days update with an audit trail, manual entries and Cronometer CSV imports always win.
