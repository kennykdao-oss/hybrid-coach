# Decision Log

| ID | Date | Decision | Status | Rationale |
|---|---|---|---|---|
| D-001 | 2026-11-29 | Independent DB is the hub; all sources are adapters | Accepted (PRD) | Data ownership, swap-ability |
| D-002 | 2026-11-29 | Cloudflare Workers + D1 + R2, single Worker (free plan) | **Approved in principle 2026-11-30**; auth revised by D-014 | Only $0 option satisfying reliability + Claude mobile (connectors are called from Anthropic's cloud). Supabase free pauses after 7 days |
| D-003 | 2026-11-29 | No unofficial Cronometer access; Apple Health bridge + CSV fallback | Accepted (PRD) | Cronometer has no personal API |
| D-004 | 2026-11-29 | Apple data pushed on unlock (Shortcuts), not pulled at 23:00 | **Proposed** | Health data is encrypted while the iPhone is locked |
| D-005 | 2026-11-29 | Approvals only in the dashboard with WebAuthn step-up; MCP has no approve tool | **Proposed** | AI must not be able to approve its own proposals |
| D-006 | 2026-11-29 | Workbook parsing runs locally (Python), uploads normalized JSON | **Proposed** | 10 ms CPU Worker limit; untrusted file handling off-server |
| D-007 | 2026-11-29 | Source files preserved read-only in `private/source/` | Done | Workbook SHA-256 `0613502923746e6c98a4b947dfe17df8177923fad544bc4bcb487652305b453a`; CSV SHA-256 `4d52667403677e2f27dafe12393a9bdccc16ee5dc205c99aa63906478a3e3b4e` |
| D-008 | 2026-11-29 | Grams-first targets; kcal derived (4/4/9) | **Proposed** | Matches historical practice; avoids kcal/macro drift |
| D-009 | 2026-11-29 | Reporting week Sun–Sat; current Sunday "in progress" | **Proposed** | Resolves Sunday-review vs nightly-consolidation conflict |
| D-010 | 2026-11-29 | Baseline-calibration phase (2–4 wks) + physician/sports-dietitian check before any deficit | **Approved by owner 2026-11-30** | Audit: implausible energy balance; prolonged low logged intake |
| D-011 | 2026-11-29 | Polling over WHOOP webhooks for MVP | **Proposed** | Simpler; daily cadence sufficient |
| D-012 | 2026-11-29 | HYBRID makes no LLM API calls; all AI runs inside the owner's Claude plan | **Proposed** | $0, no API key handling |
| D-013 | 2026-11-30 | Reference weight = 172 lb (owner, current). Last workbook weigh-in was 166.7 lb (2026-11-16); gap likely post-race carb-load + holiday water/glycogen. Calibration trend weight supersedes single readings | Accepted |
| D-014 | 2026-11-30 | Dashboard login via passkeys built into the Worker instead of Cloudflare Access, so the account never needs a payment method (Access Free may ask for one, unverified) | Proposed |
| D-015 | 2026-11-30 | Apple bridge = free iOS Shortcut first; Health Auto Export only if it fails and the owner approves | Approved by owner |
| D-016 | 2026-11-30 | Claude plan = Pro → custom connector + scheduled tasks available | Confirmed |
| D-017 | 2026-11-30 | In-app coaching option: "HYBRID Coach" page hosted in Claude (artifact) that asks Claude via the owner's plan (`sample`) and reads/proposes via the HYBRID connector (`mcp`). $0, no API key. Approval stays in the HYBRID dashboard (passkey). Fallback: Anthropic API chat in the Worker (~$1–4/month, needs approval) | **Approved by owner 2026-11-30**; built in Phase 5 |
| D-018 | 2026-11-30 | Owner keeps Cronometer Gold. Still verify which nutrients (esp. fiber, water) reach Apple Health in Phase 3 | **Decided by owner** |
| D-019 | 2026-11-30 | Scale model unknown → manual weight entry (PWA + Lock Screen Shortcut) as the default path | Accepted |
| D-020 | 2026-11-30 | Interim auth: one owner bearer token (≥ 32 chars, Worker secret) on `/api/*` and `/ingest/*` until passkey login ships; never deployed publicly before passkeys | Accepted (Phase 2) |
| D-021 | 2026-11-30 | Ingest in chunks of ≤ 90 records: bulk reads + one `db.batch()` per request, to stay inside D1 free-plan limits (≤ 100 bound params/query, ~50 calls/request) | Accepted |
| D-022 | 2026-11-30 | Nutrition conflict policy: > 50 kcal cross-source disagreement → import issue, existing value kept; within tolerance higher-priority source wins; lower priority only fills empty fields; manual/corrected rows never overwritten | Accepted (tested) |
| D-023 | 2026-11-30 | Maintenance estimate refuses when < 80% of days are fully logged, when missing days cluster on weekends, or when the result is < 1.3 × BMR. Verified on real history: only 2 of 56 four-week windows pass (both 2022–23, ≈ 2,500 kcal); 2025–26 windows are rejected as implausible (1,290–1,716) | Accepted (tested) |
| D-024 | 2026-11-30 | Visual direction: "Logbook" look (ruled sections instead of cards, Inter Tight + JetBrains Mono, one teal accent, light with matching dark mode) with the "Coach's Note" home screen (coach's note, check-in button, priorities first) | **Chosen by owner** |
| D-025 | 2026-11-30 | Cloudflare account connected via a scoped API token held by the session proxy (never in the repo or env vars); remote D1 `hybrid` created (region ENAM) with migration 0001 applied. No Worker deployed yet (per D-020) | Done |
| D-026 | 2026-11-30 | Passkey login: one-time setup links (code in the URL fragment, hashed at rest, 24 h, single use); 30-day HttpOnly/Secure/SameSite=Strict sessions; `X-Hybrid` header required for cookie writes; owner bearer token kept only for the import CLI | Built + tested |
| D-027 | 2026-11-30 | Today screen shows weekly averages only with ≥ 3 fully logged days; day-to-day weight change only when the previous weigh-in is ≤ 3 days earlier | Accepted |
| D-028 | 2026-11-30 | Review queue gains a "dismissed" status: owner closed all 54 imported items as reviewed with no data changes | Done |
| D-029 | 2026-11-30 | WHOOP API v2 (verified against developer.whoop.com): owner's own WHOOP app; Client ID/Secret entered in Settings; secret and tokens AES-GCM encrypted (TOKEN_ENCRYPTION_KEY Worker secret, AAD per field); rotation-safe refresh with a DB lock; sync in budgeted, resumable pages (≤ 10 per request); backfill from 2025-01-01 | Built + tested (14 tests) |
| D-030 | 2026-11-30 | OAuth callback returns a meta-refresh page (not a 302) so the SameSite=Strict session cookie is sent when returning to the app | Accepted |
| D-031 | 2026-11-30 | Cron triggers registered as single fixed UTC times (04:00, 11:30); comma lists were rejected by the API | Done |
| D-032 | 2026-11-30 | Apple Health bridge = owner-built iOS Shortcut posting plain `metric;date;value;unit` lines to `/ingest/shortcut` with a write-only device key. Nutrition only (Cronometer → Health); WHOOP covers steps/workouts, weight stays manual. Today's row is `provisional`, earlier days `complete` (or `partial` if macros are missing or < 500 kcal). Runs from a "Cronometer closed" automation because Health data is unreadable while the phone is locked | Built + tested (4 tests, browser E2E) |
