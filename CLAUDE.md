# CLAUDE.md — working agreement for AI-assisted development

- Read `docs/ASSESSMENT.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` before changing anything structural. Record new decisions in `DECISIONS.md`.
- **Never** read, print, commit or send anything in `private/` to external services unless the owner asks. Tests and prototypes use synthetic data only.
- Numbers are computed in tested code (`src/analytics/`), never by the LLM.
- AI may propose; only the owner approves (WebAuthn step-up in the dashboard). Do not add an MCP tool that approves, deletes or changes settings.
- No paid services, unofficial APIs, or scraping. Cronometer access is Apple Health + CSV only.
- Missing data is NULL, never 0. Imports must be idempotent and auditable.
- Per phase: confirm scope → implement → test → security review → update docs + CHANGELOG → demo.
