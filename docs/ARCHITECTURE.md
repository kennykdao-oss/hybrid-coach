# Architecture (Deliverable 4)

Status: **Proposed. Awaiting approval.** Decisions are recorded in `DECISIONS.md`.

## 1. Options compared

Scores are 1–5; higher is better.

| Criterion (weight) | A · Local-first (Mac + SQLite + local MCP) | B · Cloud (Cloudflare Workers + D1) | B′ · Cloud (Supabase free) | C · Hybrid (local DB + tunnel) |
|---|---|---|---|---|
| Reliability (critical) | 2: Mac must be awake at 23:00; sleep/lid breaks jobs | **5**: managed cron, no servers | 3: project pauses after 7 days of low activity | 2: tunnel + Mac uptime |
| Privacy (critical) | **5** | 4: your own CF account, encrypted at rest, Access-protected | 4 | 4 |
| $0 recurring (critical) | **5** | **5** | 5 | 5 |
| Claude integration (critical) | 2: **Desktop only**. Custom connectors are called from Anthropic's cloud, so mobile/web can't reach a Mac | **5**: remote MCP with OAuth on web, Desktop and mobile | 4 | 3: Cloudflare Tunnel/Tailscale Funnel to Mac; offline when the Mac sleeps |
| Automated collection (critical) | 3: WHOOP OK if awake; iPhone pushes need a reachable endpoint | **5** | 4 | 3 |
| Low maintenance (critical) | 3 | **5**: one Worker, one DB | 3 | 2 |
| iPhone access | 2 | **5**: PWA | 5 | 3 |
| Mac access | 5 | 5 | 5 | 5 |
| Data ownership (critical) | **5** | 4: plus nightly local copies → effectively 5 | 4 | 5 |
| Future expansion | 3 | 4 | 4 | 3 |
| **Verdict** | Good dev/backup mode | **✅ Recommended** | Backup option | Most complex |

**Recommendation: Option B, run "local-owned".** Cloudflare Workers + D1 is the system of record, and an automatic nightly export goes to your Mac/iCloud, so you always hold a complete, portable SQLite + JSON copy. This is the simplest option that meets *every* critical criterion, and it's the only one that gives Claude mobile access at $0.

Main trade-off: your health data lives on a third-party cloud (your own Cloudflare account). It is mitigated by access control, an encrypted backup option, least-privilege tokens, and the fact that coaching data already passes through Anthropic when you talk to Claude. **Q4** asks you to accept this.

## 2. System architecture

```mermaid
flowchart LR
  subgraph L1[Layer 1 · Sources]
    CR[Cronometer<br/>food logging]
    WH[WHOOP API v2]
    AH[Apple Health<br/>iPhone + Watch + scale]
    XL[PHAMISHED workbook<br/>+ training sheets]
    CSV[Cronometer CSV]
    ME[Manual entry]
  end

  subgraph L2[Layer 2 · Ingestion]
    SC[iOS Shortcut<br/>on app-open / 07:30 / manual]
    IMP[Local import CLI<br/>Python, runs on Mac]
    ING[/ingest API<br/>device token, schema-validated/]
    WP[WHOOP poller<br/>cron 23:00 & 07:30 ET]
    UP[Dashboard upload<br/>CSV only, 5 MB]
  end

  subgraph CF[Cloudflare Worker · single deployable]
    N[Normalize · dedupe · validate<br/>idempotent upserts]
    DB[(D1 · SQLite<br/>raw + canonical + derived)]
    AN[Analytics engine<br/>TypeScript, unit-tested]
    AL[Alert engine]
    WR[Weekly report builder]
    MCP[/mcp · Remote MCP server<br/>OAuth 2.1/]
    UI[/app · Dashboard PWA<br/>behind Cloudflare Access/]
    EM[Email notifier]
  end

  subgraph L5[Layer 5 · Experiences]
    CL[Claude web · Desktop · iOS]
    PH[iPhone / Mac browser]
    MAIL[Your inbox]
  end

  BK[(R2 nightly backup)] --> MAC[Mac launchd pull<br/>~/HYBRID/backups]

  CR --> AH
  CR --> CSV
  AH --> SC --> ING
  CSV --> UP --> ING
  XL --> IMP --> ING
  ME --> UI
  WH --> WP
  ING --> N
  WP --> N
  UI --> N
  N --> DB
  DB --> AN --> DB
  AN --> AL --> EM --> MAIL
  AN --> WR --> DB
  DB --> MCP <--> CL
  DB --> UI <--> PH
  DB --> BK
```

## 3. Data flow: one day in the life

```mermaid
sequenceDiagram
  autonumber
  participant You
  participant iPhone as iPhone (Shortcut)
  participant W as HYBRID Worker
  participant WH as WHOOP API
  participant C as Claude
  You->>iPhone: Log lunch in Cronometer (app opened → automation fires)
  iPhone->>W: POST /ingest/apple-health {today+yesterday samples} (device token)
  W->>W: validate → upsert raw_record (idempotent key) → recompute day
  Note over W: 23:00 ET cron
  W->>WH: GET cycles/recovery/sleep/workouts since last cursor (refresh token if needed)
  W->>W: normalize → dedupe workouts (WHOOP ↔ Apple) → classify day (training/rest) → status flags
  W->>W: recompute trends · adherence · completeness → evaluate alerts (dedup window)
  Note over W: 07:30 ET cron: reconcile late WHOOP scores + yesterday's late food edits
  Note over W: Sun 18:00 ET: build weekly data pack (Sun–Sat)
  C->>W: (scheduled task, Sun 18:30) get_weekly_coaching_summary → save_weekly_draft
  W-->>You: Email "Your weekly review is ready" (link to Claude + dashboard)
  You->>C: "Let's do my check-in"
  C->>W: read tools → asks follow-ups → create_macro_proposal (status=pending)
  You->>W: Dashboard → Approve (passkey) → new target_version effective Monday
```

## 4. Component responsibilities

| Component | Tech | Responsibility | Notes |
|---|---|---|---|
| Worker | TypeScript, Hono router, Zod | Serves `/app` (static PWA), `/api` (dashboard JSON), `/ingest/*`, `/mcp`, `/oauth/*`, cron handler | One `wrangler.toml` |
| DB | D1 (SQLite) | System of record. Migrations in `migrations/*.sql` | Same SQL runs locally with `wrangler d1 --local` and in tests |
| Analytics | Pure TS functions in `src/analytics/` | Rolling averages, trend weight, slope + CI, adherence, completeness, maintenance estimate, forecast; training loads (suggested top set, back-offs, warm-ups, 60% deload), HR-zone share, block calendar | **No I/O**, 100% unit-tested, deterministic |
| Import CLI | Python 3 + openpyxl (Mac) | Parse workbook, CSV and Health export.zip → canonical JSON → `POST /ingest/batch` | Keeps CPU-heavy, untrusted-file parsing off the server. Dry-run mode prints an import summary |
| Dashboard | Plain ES modules and one stylesheet, bundled into the Worker (`public/`), installable PWA | 6 pages. `theme.js` applies light/dark before first paint; `today.js` draws the top of Today from `/api/week` (`src/week.ts`, wording in `src/analytics/today.ts`); `photos.js` + `src/photos.ts` handle the owner's pictures (D-043, D-044) | No third-party analytics; strict CSP |
| MCP server | Hand-written Streamable HTTP (JSON) + OAuth 2.1 on D1 (D-033, D-034) | 10 read tools (incl. `get_training`), 5 propose/record tools | No tool can approve or change active targets or the training schedule |
| Notifier | Web Push to the home-screen app (`src/notify.ts`, `src/webpush.ts`, `public/sw.js.txt`), hourly cron | Sunday check-in (+ 6 PM follow-up if not done), training-day morning, evening log nudge (D-041) | Each reminder at most once per local day (`notification_log`); per-reminder on/off and time in Settings. Email (Cloudflare Email Routing) not used: needs a custom domain |
| Backup | Cron → JSON export to private R2 bucket. Mac launchd `hybrid-backup` pulls weekly | Restore script tested in Phase 7 | Optional age-encryption of backups |

## 5. Automation strategy (real schedulers, not UI promises)

Cloudflare Cron Triggers run in UTC. A handler maps to America/New_York and is DST-safe: it fires at both candidate UTC hours and the code checks the local time. The free plan allows 5 cron triggers; 3 are used.

| Job | Cron (UTC) | Local intent | Work |
|---|---|---|---|
| `nightly` | `0 3,4 * * *` | 23:00 ET (EDT/EST) | WHOOP pull, consolidate today as *provisional*, recompute, alerts, backup |
| `morning` | `30 11,12 * * *` | 07:30 ET | WHOOP re-pull last 48 h (late scores), mark yesterday *final* if complete, gentle missing-data nudge |
| `weekly` | `0 22,23 * * 0` | Sun 18:00 ET | Build weekly pack. Biweekly flag for formal macro evaluation |

All jobs are idempotent, write a `sync_run` row (start, end, status, counts, error), and retry with backoff (3 attempts). Failures show in Data & Settings and trigger an email when there are 2 consecutive failures.

## 6. Claude integration strategy

> **Decision D-017 (owner, 2026-11-30): coaching happens in-app via a "HYBRID Coach" page hosted in Claude.** That page asks Claude through the owner's Pro plan and reads/proposes through the HYBRID connector. Cost $0; no API key. Approvals still happen only in the HYBRID dashboard with a passkey. The plain Claude conversation (below) keeps working as a fallback.

1. **Primary:** HYBRID remote MCP server added as a **custom connector** at `https://hybrid.<your-subdomain>.workers.dev/mcp`. OAuth 2.1 login is gated by your passkey/OTP. Works in Claude web, Desktop and iOS.
2. **Weekly prep:** a Claude **scheduled task** (Sun 18:30 ET) runs the weekly-review prompt and calls `save_weekly_draft`. If your plan or surface doesn't support it, the deterministic report plus email reminder is the fallback.
3. **Coaching instructions:** `COACHING_INSTRUCTIONS.md`, pasted into a Claude **Project** (custom instructions), and also served by MCP as a `prompt` resource so it stays in sync. Portable to other LLMs.
4. **Model-agnostic:** MCP is an open standard (ChatGPT and others support remote MCP). The REST `/api` exists too.
5. **Fallback:** a "Copy weekly pack" button produces a Markdown pack you can paste into any AI.

**Permission boundary:** MCP tools are split into `read:*` and `propose:*` scopes. There is **no** approve, delete or settings tool. Approval endpoints live only under `/api/approvals/*` and require a Cloudflare Access session plus a fresh WebAuthn assertion (step-up). The MCP OAuth token cannot satisfy that check.

## 7. Mobile access strategy
- Dashboard = installable **PWA** (Add to Home Screen). Dark-first, designed mobile-first (see prototype).
- iOS Shortcuts:
  1. **"HYBRID Sync"** (runs on app-open of Cronometer/WHOOP, 07:30, or manually).
  2. **"Log weight"** (Ask for number → POST): ~5 seconds, can live on the Lock Screen / Action Button.
- Claude iOS app for coaching.

## 8. Expected recurring cost

| Item | Free allowance | Expected use | Cost |
|---|---|---|---|
| Workers requests | 100k/day | < 500/day | $0 |
| Cron triggers | 5 | 3 | $0 |
| D1 storage / rows | Free tier caps | ~20 MB after 5 years; < 50k row reads/day | $0 |
| R2 backups | 10 GB | < 1 GB | $0 |
| Cloudflare Access | 50 users | 1 | $0 |
| Email Routing | free | < 10/week | $0 |
| WHOOP API | free | ~20 calls/day | $0 |
| Claude | existing plan | connector + 1 scheduled task/week | $0 (plan usage) |
| Domain | optional | use `workers.dev` | $0 |
| **Total** | | | **$0/month** |

Optional, **needs your approval**: Health Auto Export Premium ~$25 one-time; a custom domain ~$10/yr.
Guardrail: a usage check in the nightly job emails you at 50% of any free limit. No billing method needs to be added to Cloudflare for the free plan.

## 9. Fallbacks
| If… | Then… |
|---|---|
| Apple Health Shortcut proves unreliable | Health Auto Export (approval), or weekly Cronometer CSV + manual weight |
| Cronometer stops writing to Health | Weekly CSV upload (all nutrients, 30 s) |
| WHOOP API down or token revoked | Data marked missing, email to reconnect. WHOOP CSV export backfill |
| Cloudflare unavailable or you want to leave | Restore the nightly SQLite into Option A (local Mac mode, same code via `wrangler dev` / Node) |
| Claude connector unavailable | Copy-paste weekly pack, or a local MCP in Claude Desktop |

## 10. Major trade-offs
1. **Cloud custody vs. Claude mobile access.** Chose cloud, with local copies.
2. **Shortcuts (free, needs unlock) vs. paid background exporter.** Chose free, with multiple unlock-time triggers.
3. **Twice-daily polling vs. webhooks.** Chose polling (simpler, sufficient).
4. **Deterministic analytics vs. AI judgement.** Numbers come from code; judgement from Claude, with explicit rules and floors.
5. **Local parsing of spreadsheets vs. server upload.** Chose local for security and CPU limits; CSV upload allowed in the dashboard.
