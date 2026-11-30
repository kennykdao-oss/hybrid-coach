# HYBRID — Nutrition. Recovery. Performance.

Private, single-user AI nutrition & recovery coaching system. An independent database collects data from Cronometer, WHOOP, Apple Health and the historical PHAMISHED workbook. Tested analytics turn it into trends, and Claude (via a remote MCP connector) acts as the coach.

**Status: Phase 2 in progress.** Server, database and importers are built and tested locally. Nothing is deployed and no paid services are enabled.

| Start here | |
|---|---|
| `docs/ASSESSMENT.md` | Requirements review, contradictions, open questions (Q1–Q6) |
| `private/HISTORICAL_AUDIT.md` | Workbook audit (**real data, git-ignored**) |
| `docs/INTEGRATIONS.md` | Feasibility matrix with sources |
| `docs/ARCHITECTURE.md` | Recommended stack, diagrams, costs, trade-offs |
| `docs/DATA_MODEL.md` | ERD + schema |
| `docs/SECURITY.md` | Threat model, disclosure |
| `docs/COACHING_INSTRUCTIONS.md` | Portable coach system prompt |
| `docs/EXAMPLE_COACHING_SESSION.md` | Simulated Sunday session |
| `docs/ROADMAP.md` · `docs/TEST_PLAN.md` · `docs/DECISIONS.md` | Plan, tests, decision log |
| `prototype/index.html` | Interactive visual prototype (synthetic data) |

## Open the prototype
Open `prototype/HYBRID-prototype.html` in any browser (double-click; works offline apart from web fonts). `prototype/index.html` is the artifact source; run `prototype/build.sh` after editing it. Use the **Desktop / iPhone** toggle in the top bar, or just resize the window.

## Develop locally
```bash
npm install
```
```bash
npm test && python3 -m pytest -q tools/tests
```
```bash
npm run db:migrate:local && npx wrangler dev
```
Put `OWNER_TOKEN=<random 40+ chars>` in `.dev.vars` (git-ignored). Then import, from the repo root:
```bash
HYBRID_TOKEN=<same token> python3 -m tools.hybrid_import workbook "private/source/<workbook>.xlsx" --post http://127.0.0.1:8787
```
Use `--dry-run` to see the import summary and review items without sending anything.
