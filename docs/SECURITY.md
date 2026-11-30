# Security & Privacy Design

## Threat model (single user, sensitive health data)
| Threat | Control |
|---|---|
| Someone finds the dashboard URL | Cloudflare Access in front of `/app` and `/api` (email OTP or passkey; only your address allowed). The Worker *also* verifies the Access JWT (`Cf-Access-Jwt-Assertion`, audience-checked), so it doesn't depend on edge config alone |
| Stolen MCP token / rogue AI action | OAuth 2.1 with PKCE and short-lived access tokens (1 h) + rotating refresh tokens. Scopes `read` and `propose` only. **No approve, delete or settings tool exists.** Approvals need an Access session **plus** a fresh WebAuthn assertion |
| Leaked iPhone Shortcut token | Per-device key (`hyb_` + 48 hex), shown once, only its SHA-256 stored, revocable in Settings. Accepted **only** by `POST /ingest/shortcut` (refused by `/api/*` and `/ingest/batch`). Body ≤ 32 KB, only the last 14 days, values range-checked and schema-validated, source `apple_health` (priority below manual and Cronometer CSV, so it can never overwrite them). Cannot read data |
| WHOOP token theft | Tokens encrypted with AES-GCM (key = Worker secret) in KV. Least-privilege scopes. Revocation handled. Never logged |
| Malicious spreadsheet | Parsed **locally** by the import CLI with openpyxl in read-only, `data_only` mode. No macros, external links or formulas evaluated. Size cap 25 MB. Text cells imported as inert strings. Dashboard upload accepts **CSV only**, ≤ 5 MB, MIME + content sniffing |
| Prompt injection via imported notes | Coach and client notes are returned by MCP inside a `data` field labelled `untrusted_historical_text`. Coaching instructions tell the model to ignore embedded instructions. No tool output is ever used as instructions server-side |
| Secrets in git | `.gitignore` excludes `private/`, data files, `.env*`, `.dev.vars`. A pre-commit hook (gitleaks) runs in Phase 2. Only `.env.example` is committed |
| Over-sharing with AI provider | MCP tools return aggregates by default. Raw notes only on explicit request. A settings page discloses what Claude can read and write |
| Logs leak data | Structured logs hold IDs and counts only. Error messages are redacted. No request bodies logged |
| Data loss | Nightly R2 backup (30 daily + 12 monthly) + weekly Mac pull. Quarterly restore test |
| Account takeover (Cloudflare/GitHub) | Hardware key / passkey 2FA, recovery codes offline. No API tokens with account-wide scope |
| XSS / CSRF in dashboard | Strict CSP (`default-src 'self'`). No third-party scripts. SameSite=Strict cookies. CSRF token on mutations |

## Data processing disclosure
| Where | What | Why |
|---|---|---|
| Your Cloudflare account (US) | Everything in the database | System of record |
| Your Mac / iCloud Drive | Backups | Ownership |
| WHOOP | Nothing sent. Data only read | Source |
| Anthropic (Claude) | Only what tools return during *your* conversations and scheduled tasks | Coaching |
| Email (Cloudflare Email Routing → your inbox) | Short notifications, **no health values in the subject**; body has minimal numbers + a link | Alerts |
| Third-party analytics | **None** | — |

## Deletion & export
- `Export everything` → ZIP of JSON + CSV + SQLite dump.
- Per-record delete; full purge (DB + R2 + KV) behind passkey + typed confirmation.
- Revoking WHOOP deletes the stored tokens and calls WHOOP's revoke endpoint.
