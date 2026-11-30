# Requirements Assessment (Deliverable 1)

Status: **Draft for owner review** · 2026-11-29 · Inputs: PRD (6 discovery rounds), PHAMISHED workbook, Cronometer `dailysummary.csv`, current vendor documentation (see `INTEGRATIONS.md`).

The real-data findings are in `private/HISTORICAL_AUDIT.md`. This file only references them at summary level.

---

## 1. Confirmed requirements (stable, no further input needed)

| Area | Requirement |
|---|---|
| Positioning | Single-user, private coaching system. Not a tracker, not SaaS, not medical |
| Independence | An owned database is the hub. Cronometer, WHOOP, Apple Health and Claude are replaceable adapters |
| Cost | $0 additional recurring. No paid service enabled without explicit approval |
| Logging | Food stays in Cronometer. No food database. Manual weight entry under 10 s |
| Targets | Training-day and rest-day targets: kcal, protein, carbs, fat, fiber, hydration. Grams-first, versioned, effective-dated |
| Approval | AI proposes; **only you approve**. Full history of approved and rejected proposals |
| Cadence | Nightly consolidation ~23:00 ET; morning reconciliation; weekly review Sunday evening; formal macro evaluation every other Sunday; out-of-cycle only for safety |
| Coaching surface | Claude conversation. Dashboard for data and management. No embedded chatbot |
| Scope limits | No workout programming. No progress photos, body measurements or bloodwork in v1 |
| Data rules | Missing ≠ zero. Idempotent imports. Auditable corrections. Raw kept separate from derived |
| Privacy | Synthetic data in prototypes and tests. No third-party analytics. Imported text is never treated as instructions |
| Model-agnostic | Coaching instructions and data API are portable to other LLMs |

## 2. Contradictions and conflicts (need a decision or an accepted trade-off)

| # | Conflict | Recommendation |
|---|---|---|
| C1 | **"Starting phase is expected to be fat loss"** vs. the audit. Logged intake has averaged ~1,250–1,400 kcal for ~2 years at 13–16k steps plus HYROX/lifting, yet weight fell only ~0.1–0.25 lb/wk. Either intake is substantially under-captured or energy availability has been low for a long time. | Start with a **2–4 week "Baseline calibration" phase at maintenance-oriented targets**, with complete logging, including weekends and estimates. In parallel, a **physician / sports dietitian check** (bloodwork, which your former coach also advised). Decide on the fat-loss phase afterwards, from trustworthy data. → **Q1** |
| C2 | PRD reference weight **172 lb** vs. last recorded **166.7 lb (Nov 16)**. | Use the first new weigh-ins as the reference. Confirm whether 172 is a post-race / Thanksgiving reading. → **Q2** |
| C3 | "Automatic nutrition collection, ideally no daily exports" vs. **Cronometer has no official personal API**. | Cronometer → Apple Health → iPhone Shortcut → HYBRID covers the **core macros** (to be device-verified). Cronometer CSV import stays the fallback and backfill path. No unofficial or scraped endpoints. |
| C4 | "Nightly 11 p.m. job pulls Apple Health" vs. **iOS encrypts Health data while the phone is locked**. Shortcuts that read Health fail on a locked device. | Apple-side data is **pushed when the phone is unlocked**: on opening Cronometer/WHOOP, plus a morning automation, plus a manual "Sync now" Shortcut. The 23:00 server job consolidates whatever has arrived. WHOOP needs no phone at all. |
| C5 | "Local-first / data ownership" vs. "iPhone access and Claude on mobile". **Claude custom connectors are called from Anthropic's cloud**, so a Mac-only server is unreachable from Claude mobile and web. | A cloud-hosted primary on a free tier you own, with **nightly encrypted exports to your Mac / iCloud Drive** so you always hold a full copy. See ARCHITECTURE. → **Q4** |
| C6 | "Approval mechanism the AI cannot bypass" vs. "Claude is the coaching interface". | Claude can only **create** proposals (MCP write tool). **Approval happens in the HYBRID dashboard**, behind passkey login. No MCP tool can approve. |
| C7 | "Sunday evening review" vs. "nightly consolidation at 23:00". | Default reporting week = **Sunday → Saturday (previous 7 complete days)**. The current Sunday is shown separately as *in progress*. Configurable. |
| C8 | "Don't assume Claude can initiate conversations" vs. Claude now has **scheduled tasks** (paid plans) that can run a prompt with connectors. | Use a Claude scheduled task (Sun ~18:30 ET) to **pre-draft** the weekly report into HYBRID. You still open the conversation. Fallback: the HYBRID server builds the report itself, plus an email reminder. Needs testing on your plan. → **Q5** |
| C9 | Hydration is a required target, but water logging has been inconsistent (≈0.7 L/day logged in Oct–Nov 2026). | Keep the hydration target. Treat logged water as **"recorded hydration"** with a completeness flag. Alert only on *low recording*, never on "dehydration". |

## 3. Unresolved technical decisions (my recommended default in bold)

1. Hosting: **Cloudflare Workers + D1 (free)** vs. Supabase free (pauses after 7 days of inactivity) vs. Mac-only local.
2. Auth: **Cloudflare Access (free) with one-time PIN / passkey** for the dashboard, plus **OAuth 2.1** (workers-oauth-provider) for the MCP connector.
3. Apple bridge: **iOS Shortcuts (free)** vs. Health Auto Export Premium (~$25 lifetime, *paid*: requires approval).
4. Backup target: **nightly JSON + SQLite dump to private R2 (free), and a weekly pull to Mac via a launchd script**.
5. Notifications: **email via Cloudflare Email Routing to your verified address**, plus an in-dashboard notification center. iOS push postponed.
6. Weight forecasting model: **exponentially smoothed trend weight + robust (Theil–Sen) slope on 28 days, with an 80% band**.
7. Training-day classification: **planned schedule by default, overridden by WHOOP/Apple workout ≥ 30 min, with manual override**.

## 4. Important missing requirements (proposed additions)

| # | Missing | Proposed default |
|---|---|---|
| M1 | **Safety floors** for any proposed target | kcal ≥ max(1,800, est. BMR × 1.3) while training; protein 1.6–2.2 g/kg; fat ≥ 20% kcal and ≥ 0.6 g/kg; carbs ≥ 3 g/kg on training days. Configurable, but *raising* a floor needs no friction and *lowering* one requires an explicit confirmation |
| M2 | **Logging-completeness standard** | A day counts as "complete" if marked complete in a Shortcut prompt, OR kcal ≥ 60% of target and macro-kcal consistency holds. Reviews need ≥ 5 complete days/week and ≥ 1 complete weekend day before any target change |
| M3 | **Structured weekly subjective check-in** | 6 quick 1–5 ratings (energy, hunger, training quality, run feel, sleep quality, stress) + notes, captured during the Claude conversation via `record_checkin` |
| M4 | **Travel / vacation mode** | Pause alerts and forecasts. Time-zone-aware day boundary. Simplified "protein + steps" goals. Korea trip (Feb 8–17 2027, UTC+9, 14 h ahead of ET) is the first real test |
| M5 | **Day boundary definition** | A nutrition "day" is your local calendar day at the time of logging. WHOOP recovery attaches to the day the sleep *ended*; WHOOP strain attaches to the cycle start date |
| M6 | **Minimal strength signal without a spreadsheet** | Optional weekly "top set" entry (squat/bench/deadlift: load × reps @RPE) captured in the check-in. Otherwise "performance" is subjective only |
| M7 | **Account recovery and lockout** | Recovery codes stored offline. The Cloudflare account is protected by a hardware or passkey 2FA |
| M8 | **Data retention and deletion** | Indefinite by default. One-click full export. Hard delete per record and full purge |
| M9 | **AI-provider disclosure** | Every MCP tool response contains only the data needed. A settings page lists exactly what Claude can read and write |

## 5. Scope risks

| Risk | Impact | Mitigation |
|---|---|---|
| Cronometer → Apple Health may not export fiber, or may export inconsistently (forum reports) | Fiber/water gaps in automation | Verify on device in Phase 3. CSV import weekly as the gap-filler. "Fiber via CSV" is acceptable |
| iOS personal automations are unreliable on some iOS versions | Missed Apple data | Multiple triggers + idempotent upserts + a "last received" indicator + a gentle reminder |
| WHOOP developer apps start in a 10-member Sandbox tier | None for single use (you are 1 member) | Stay in Sandbox. Never request tier upgrades |
| Cloudflare free-tier limits (10 ms CPU per invocation, D1 daily row caps enforced since 2026-09-01) | Heavy jobs fail | Workbook parsing runs **locally** (Python), then uploads normalized JSON. Server jobs are I/O-bound. Expected usage is < 1% of free limits |
| The "coach quality" bar | Product feels like charts, not a coach | Deliverable 6 + the coaching instruction file + decision journal + safety evals in the test plan |
| Scope creep (race fueling, refeeds, alerts × 9) | Slower MVP | MVP ships 5 alert types. Competition-prep phase is defined but its race-fueling module is post-MVP |

## 6. Unnecessary complexity (recommend dropping or deferring)

- **WHOOP webhooks**: a nightly + morning poll is enough for a daily coaching product. Defer.
- **A native iOS app**: not needed. Shortcuts + PWA cover it.
- **Separate Recovery page**: keep it, but as a light page. Overview carries the key numbers.
- **Full transcript storage**: store summaries and decisions only (as the PRD prefers). Transcripts via manual paste later.
- **Secondary micronutrients**: import the full Cronometer CSV into raw storage (cheap), but surface only fiber, saturated fat, sodium and alcohol.
- **Additional macro categories** (deadlift day, long run day): explicitly out, per the PRD.
- **Real-time sync**: not needed. Twice-daily consolidation plus on-unlock pushes.

## 7. Simplification opportunities

1. **One deployable**: a single Cloudflare Worker serves the dashboard, the ingestion endpoints, cron jobs and the MCP server. One D1 database. One repo. One `wrangler deploy`.
2. **Grams-first targets**: store protein/carbs/fat/fiber grams. kcal is derived. This matches your coach's spreadsheet formula.
3. **Workbook import is a local, one-time-plus-repeatable CLI**, not an upload pipeline. Upload in the dashboard is a later convenience.
4. **Coaching logic lives in two places only**: tested TypeScript analytics (numbers) and `COACHING_INSTRUCTIONS.md` (judgement). Claude never computes averages.

## 8. Questions that materially affect implementation

| ID | Question | Why it matters |
|---|---|---|
| **Q1** | Do you approve starting with a **2–4 week baseline-calibration phase** (complete logging, maintenance-oriented targets) **and** booking a physician / sports-dietitian check before HYBRID proposes any deficit? | Determines the first phase, targets and safety floors |
| **Q2** | What is your **current** weight, and where does 172 lb come from? | Forecast baseline and goal-progress maths |
| **Q3** | **Smart scale brand/model?** | Decides scale → Apple Health vs. manual-only weight entry |
| **Q4** | Are you comfortable with your health data stored in **your own Cloudflare account** (US cloud, encrypted at rest, access-controlled), with nightly copies to your Mac? The alternative is Mac-only, which **loses Claude mobile/web access and iPhone dashboard access when you're away from home**. | Core architecture choice |
| **Q5** | Which **Claude plan** are you on (Pro / Max)? | Custom connectors + scheduled tasks availability |
| **Q6** | OK to use a **free iOS Shortcut** bridge? Or would you approve **Health Auto Export Premium (~$25 one-time)** if Shortcuts prove unreliable? | Apple Health automation path |

## 9. Owner answers (2026-11-30)
| Q | Answer | Effect |
|---|---|---|
| Q1 | Yes to baseline calibration + professional check | First phase = calibration (D-010) |
| Q2 | 172 lb is current | Goal distance 12 lb; trend weight from new weigh-ins (D-013) |
| Q3 | Scale unknown | Manual entry default (D-019) |
| Q4 | Asked whether Cloudflare is free | Yes for Workers/D1/R2; passkey login in-Worker avoids any card (D-014) |
| Q5 | Pro | Connector + scheduled tasks (D-016) |
| Q6 | Free Shortcut first | D-015 |
| New | Wants coaching in the app | Proposed D-017 |
| New | Considering dropping Cronometer Gold | Proposed D-018 |
