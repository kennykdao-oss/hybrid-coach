# Product Requirements: register

The PRD v1 (6 discovery rounds, received 2026-11-29) is the governing document. This register condenses it into traceable IDs used by tests and roadmap items.
**Action for the owner:** save the original PRD text verbatim as `docs/PRD_v1_original.md` so it lives in the repo.

| ID | Requirement (condensed) | PRD § | Phase |
|---|---|---|---|
| R-ARCH-1 | Independent owned DB is the hub; sources are adapters | 5 | 2 |
| R-COST-1 | $0 additional recurring; no paid service without approval | 6 | all |
| R-SRC-CR | Cronometer remains the food logger; official methods only; CSV fallback | 7.1 | 2–3 |
| R-SRC-WH | WHOOP OAuth: recovery, HRV, RHR, sleep, strain, workouts; baseline-relative | 7.2 | 3 |
| R-SRC-AH | Apple Health bridge: steps, workouts, distance/pace, HR, active energy, weight, nutrition | 7.3 | 3 |
| R-SRC-SC | Smart scale or < 10 s manual weight | 7.4 | 2–3 |
| R-SRC-XL | Historical workbook import: idempotent, cell refs, no invention, conflicts flagged, summary | 4 | 2 |
| R-SYNC-1 | Nightly ~23:00 ET consolidation + morning reconciliation; real scheduler | 8 | 6 |
| R-SYNC-2 | Workout dedupe; idempotent jobs; missing ≠ zero; record status taxonomy | 8 | 2–4 |
| R-TRAIN-1 | Default schedule (M legs, T bench+run, Th upper+run, F deadlift; W/Sa/Su rest; Sa F45 optional) | 9 | 2 |
| R-SCOPE-1 | No workout programming | 9 | 5 |
| R-NUT-1 | Phases: cut, maintenance, build, competition prep; changes need approval | 10.1 | 2/5 |
| R-NUT-2 | Training/rest targets: kcal, P, C, F, fiber, hydration; no invented initial targets | 10.2 | 2 |
| R-NUT-3 | Explainable maintenance estimate with confidence | 10.3 | 4 |
| R-NUT-4 | Biweekly formal macro evaluation; weekly check-ins; explicit approval; history | 10.4 | 5 |
| R-NUT-5 | Safeguards: aggressive deficits, repeated cuts, low protein/fat, LEA, scale over-reliance, compensatory restriction | 10.5 | 4–5 |
| R-WEEK-1 | Sunday 2-min overview → adaptive questions → finalize → 2–3 priorities → memory | 11 | 5 |
| R-ALERT-1 | 9 alert categories, persistence/baseline/dedup aware | 12 | 4/6 |
| R-MEM-1 | Personal knowledge (reviewable/deletable) + structured decision journal | 13 | 5 |
| R-UI-1 | Dark, premium, WHOOP-inspired (not copied); iPhone + Mac; 15-second overview | 14–15 | 1 |
| R-UI-2 | Pages: Overview, Nutrition, Recovery, Progress, Coaching, Data & Settings | 15 | 1 |
| R-AN-1 | Advanced analytics with coverage, explanations, no misleading precision | 16 | 4 |
| R-DB-1 | Normalized, versioned, auditable, raw vs derived, backups/migrations | 17 | 2 |
| R-MCP-1 | Read + controlled write tools; AI cannot approve; model-agnostic; instruction file | 18 | 5 |
| R-SEC-1 | Auth, least privilege, secret storage, upload safety, no tracking, disclosure | 19 | all |
| R-OUT-1 | Out of scope v1: photos, measurements, bloodwork, social, embedded chatbot | 2, 15.6 | — |
