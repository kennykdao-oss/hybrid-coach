# Setup (draft; finalized in Phase 7)
1. Accounts (free): Cloudflare (passkey 2FA), WHOOP Developer Dashboard app (Sandbox tier), GitHub private repo.
2. `npm i`, `wrangler d1 create hybrid`, `wrangler d1 migrations apply hybrid`.
3. `wrangler secret put` for every key in `.env.example`.
4. Protect `/app/*` and `/api/*` with a Cloudflare Access self-hosted app (allow: your email).
5. `wrangler deploy`, then add `https://…/mcp` in Claude → Settings → Connectors → Add custom connector.
6. Install the iOS Shortcuts "HYBRID Sync" + "Log weight"; create automations (App opened: Cronometer, WHOOP; Time 07:30). Set them to run immediately.
7. Run `python tools/import_workbook.py --dry-run "<workbook>.xlsx"`, review the summary, then run it without `--dry-run`.
8. Mac backup: `launchctl load ~/Library/LaunchAgents/com.hybrid.backup.plist`.
