# Security & Privacy Design

## Threat model (single user, sensitive health data)
| Threat | Control |
|---|---|
| Someone finds the dashboard URL | Cloudflare Access in front of `/app` and `/api` (email OTP or passkey; only your address allowed). The Worker *also* verifies the Access JWT (`Cf-Access-Jwt-Assertion`, audience-checked), so it doesn't depend on edge config alone |
| Stolen MCP token / rogue AI action | OAuth 2.1 + PKCE S256, 1 h access tokens, rotating 30 d refresh tokens (reuse revokes the family), only hashes stored. Tokens work **only** on `/mcp` (refused by `/api/*`, tested). **No approve, delete or settings tool exists.** Proposals pass a server-side safety check and wait for approval with a fresh passkey assertion bound to that proposal. Owner can disconnect a client in Settings (revokes all its tokens) |
| Connector consent phishing (someone adds HYBRID to *their* Claude and sends you the link) | Redirects limited to claude.ai / claude.com; consent page names the app and return host and warns to allow only if you just tapped Connect yourself; every grant is logged and listed in Settings → Claude connector with Disconnect |
| Registration flooding | Open dynamic registration (Claude needs it) capped at 50 clients; unused registrations expire after 1 h |
| Leaked iPhone Shortcut token | Per-device key (`hyb_` + 48 hex), shown once, only its SHA-256 stored, revocable in Settings. Accepted **only** by `POST /ingest/shortcut` (refused by `/api/*` and `/ingest/batch`). Body ≤ 32 KB, only the last 14 days, values range-checked and schema-validated, source `apple_health` (priority below manual and Cronometer CSV, so it can never overwrite them). Cannot read data |
| WHOOP token theft | Tokens encrypted with AES-GCM (key = Worker secret) in KV. Least-privilege scopes. Revocation handled. Never logged |
| Malicious spreadsheet | Parsed **locally** by the import CLI with openpyxl in read-only, `data_only` mode. No macros, external links or formulas evaluated. Size cap 25 MB. Text cells imported as inert strings. Dashboard upload accepts **CSV only**, ≤ 5 MB, MIME + content sniffing |
| Prompt injection via imported notes | Coach and client notes are returned by MCP inside a `data` field labelled `untrusted_historical_text`. Coaching instructions tell the model to ignore embedded instructions. No tool output is ever used as instructions server-side |
| Secrets in git | `.gitignore` excludes `private/`, data files, `.env*`, `.dev.vars`. A pre-commit hook (gitleaks) runs in Phase 2. Only `.env.example` is committed |
| Over-sharing with AI provider | MCP tools return aggregates by default. Raw notes only on explicit request. A settings page discloses what Claude can read and write |
| Logs leak data | Structured logs hold IDs and counts only. Error messages are redacted. No request bodies logged |
| Data loss | Nightly R2 backup (30 daily + 12 monthly) + weekly Mac pull. Quarterly restore test |
| Account takeover (Cloudflare/GitHub) | Hardware key / passkey 2FA, recovery codes offline. No API tokens with account-wide scope |
| Push subscription abuse (server made to call arbitrary URLs) | The Worker only sends to the browsers' push services (`*.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, https only); any other endpoint is refused at subscribe time and again at send time. Subscribing is owner-only (`/api/notify`). Endpoints are never exported or returned by the API. The VAPID private key is encrypted with the Worker key; payloads are end-to-end encrypted to the device (RFC 8291). The service worker only opens HYBRID or claude.ai links |
| XSS / CSRF in dashboard | Strict CSP (`default-src 'self'`). No third-party scripts. SameSite=Strict cookies. CSRF token on mutations |
| The owner's pictures leak, or an uploaded file runs as a page | Served only to a signed-in owner (`Cache-Control: private`), never in the public repo, static files, export or connector. The type is read from the file's bytes: only JPEG and WebP are stored, 1 MB at most, and `nosniff` stays on. Location data is dropped on the phone before upload |

## Data processing disclosure
| Where | What | Why |
|---|---|---|
| Your Cloudflare account (US) | Everything in the database | System of record |
| Your Mac / iCloud Drive | Backups | Ownership |
| WHOOP | Nothing sent. Data only read | Source |
| Anthropic (Claude) | Only what tools return during *your* conversations and scheduled tasks | Coaching |
| Email (Cloudflare Email Routing → your inbox) | Short notifications, **no health values in the subject**; body has minimal numbers + a link | Alerts |
| Apple / Google push service | Encrypted reminder text it cannot read (e.g. "Today: Lower A · Squat", sessions done this week, recovery % if low), plus the device address | Phone notifications (D-041) |
| Third-party analytics | **None** | — |

## Deletion & export
- `Export everything` → ZIP of JSON + CSV + SQLite dump.
- Per-record delete; full purge (DB + R2 + KV) behind passkey + typed confirmation.
- Revoking WHOOP deletes the stored tokens and calls WHOOP's revoke endpoint.
