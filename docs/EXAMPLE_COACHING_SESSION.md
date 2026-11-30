# Example weekly coaching session (Deliverable 6)

> **Synthetic data.** This uses your profile and goals but invented numbers. It is a formal (biweekly) review, set in spring 2027 after a completed baseline-calibration phase. The same scenario can be replayed in the prototype (Coaching → "Tonight's session"). The prototype computes its numbers from its own synthetic generator, so they differ slightly from this document.

**Context HYBRID passes to Claude** (`get_weekly_coaching_summary`, week Sun Mar 7 → Sat Mar 13, 2027):

| Metric | This week | Prev. week | Target / baseline |
|---|---|---|---|
| Trend weight (7-day) | 169.6 lb | 170.9 lb | Goal 160 · rate −1.3 lb/wk (0.77%/wk) vs plan 0.5–1.0 lb/wk |
| Phase | Cut · week 3 of ~12 | | Approved Feb 21 |
| Nutrition completeness | 6/7 complete, 1 partial (Sat dinner) | 7/7 | ≥ 5 incl. 1 weekend |
| Calories (avg vs day-correct target) | 2,280 vs 2,330 (98%) | 2,350 vs 2,330 | Training 2,450 / Rest 2,150 |
| Protein | 178 g (102%) | 181 g | 175 g |
| Carbs: training days | 252 g (93%) | 266 g | 270 g |
| Fat | 72 g (96%) | 74 g | 75 g |
| Fiber | 24 g (69%) | 22 g | 35 g |
| Recorded water | 2.6 L (87%) · 7/7 days | 2.4 L | 3.0 L |
| WHOOP recovery | 49% avg | 61% | Baseline 63% (90-day) |
| HRV | 58 ms | 66 ms | Baseline 67 ms (−13%) |
| RHR | 52 bpm | 50 | Baseline 49 |
| Sleep | 6.5 h avg · 3 nights < 6.5 h | 7.2 h | Need ~7.6 h |
| Training | 4/4 planned + F45 Sat · strain 14.2 avg | 4/4 | |
| Alerts | 🟡 *Recovery below baseline 5 of last 7 days* (coaching-level) | | |

---

## 1 · Two-minute report (Claude)

> **Overall:** A strong, consistent week on the food side, but your body's sending a "slow down" signal. You're losing faster than we planned, and recovery has slipped below your normal range.
>
> **Went well**
> - Protein 178 g/day and calories at 98% of the day-correct targets. That's six fully logged days plus a partial Saturday. That's what good adherence looks like.
> - All four sessions done, plus F45.
> - Water recorded every day (2.6 L avg). That habit has stuck for 3 weeks now.
>
> **Needs attention**
> - Trend weight is down **1.3 lb this week (0.77%)**, and about 1.2 lb/wk over 3 weeks. That's at the fast end of our 0.5–1.0 lb plan.
> - Recovery averaged **49% vs your 63% baseline**, HRV is −13% and RHR +3 bpm. Sleep averaged 6.5 h with three short nights.
> - Fiber is still at 24 g against 35 g.
>
> **Preliminary take:** I'm not going to cut anything. I'm leaning toward **adding food on training days**, but I want to hear how training actually felt before I suggest it.
>
> **A few questions:**
> 1. Your Friday deadlift session had the lowest recovery of the week (31%). How did the working sets feel compared with two weeks ago?
> 2. Three nights under 6.5 h. Was that work, late training, or something else?
> 3. Saturday shows a partial log after 6 pm. Roughly what was dinner?
> 4. How's hunger been, especially in the evenings?

## 2 · Athlete's hypothetical answers

> 1. "Deadlifts felt heavy. Same weight as 2 weeks ago but RPE 9 instead of 8. Thursday intervals felt flat too."
> 2. "Product launch at work. Up until midnight Tue–Thu. Should calm down after Wednesday."
> 3. "Korean BBQ with friends. Probably ~1,200 kcal, mostly meat, some rice and soju."
> 4. "Hungry at night, especially after training days."

## 3 · Revised assessment (Claude)

> Thanks, that changes the picture in two ways.
>
> - **Saturday:** I logged an estimate of ~1,200 kcal (marked *estimated*). Your week is now 7/7 accounted for, so the faster loss is real. It isn't a logging gap.
> - **Performance:** A rising RPE at the same load, flat intervals, night-time hunger and lower recovery, all during faster-than-planned loss, point toward **under-fueling around training**. Some of the recovery dip is very likely the work-week sleep, too. I can't separate those two causes from one week of data, so I'll treat this as a modest, reversible adjustment, not a big swing.
>
> **Recommendation:** add **+40 g carbs on training days only** (2,450 → ~2,610 kcal). Rest days stay as they are. Put most of it in the 2–3 hours before lifting. That should bring the loss rate back toward ~0.8–1.0 lb/wk while supporting your sessions. Protein and fat are unchanged. I'll check in 2 weeks: if weight loss stalls *and* recovery is back to baseline, we can revisit.
>
> I'm **not** suggesting any change to your training. That's your call and your coach's.

## 4 · Proposed macro decision

`create_macro_proposal` (created_by = `ai:claude`, status = **pending**):

| | Current (v7, from Feb 21) | Proposed (v8, from Mon Mar 15) |
|---|---|---|
| Training day | 2,450 kcal · P 175 · C 270 · F 75 · Fiber 35 | **2,610 kcal · P 175 · C 310 · F 75 · Fiber 35** |
| Rest day | 2,150 kcal · P 175 · C 195 · F 75 · Fiber 35 | unchanged |
| Weekly avg | ~2,320 kcal | ~2,410 kcal (+90/day) |

- **Server safety check:** ✅ protein 2.3 g/kg (≥ 1.6) ✅ fat 26% of kcal / 1.0 g/kg ✅ training carbs 4.0 g/kg ✅ not a consecutive reduction ✅ above calorie review floor.
- **Expected outcome:** trend loss 0.8–1.0 lb/wk; recovery back to ≥ 58% within 2 weeks; deadlift RPE back to ~8 at the same load.
- **Uncertainties:** sleep confound (launch week); one week of recovery data; RPE is self-reported.

## 5 · Approval mechanism

Claude replies: *"I've created the proposal. Review, edit or reject it in **HYBRID → Coaching → Pending proposals**. Nothing changes until you approve it there."*

In the dashboard you see a diff and the safety check. **Approve** requires your Face ID/Touch ID passkey (WebAuthn step-up). Claude's connector token cannot approve. The result: `approval` row → new `target_version` v8, effective Mon Mar 15 → the journal entry is updated. **Reject** records your reason and leaves v7 active.

## 6 · This week's priorities (`create_weekly_action_items`)

1. **Pre-lift carbs:** ≥ 80 g carbs in the 3 h before each of Mon/Tue/Thu/Fri sessions (e.g. rice + chicken, or a bánh mì + banana). *Measured: Cronometer "Pre Workout" group.*
2. **Sleep floor:** ≥ 7 h on ≥ 4 nights, with lights-out by 23:15 once the launch ends Wednesday. *Measured: WHOOP.*
3. **Fiber ≥ 30 g on 5 days:** oats made with oat milk + berries at breakfast, plus an extra cup of vegetables in your phở or stir-fry. *Measured: Cronometer fiber.*

Carried forward: "Log weekend meals, even as estimates" → marked **done** (estimate logged).

## 7 · Resulting decision-journal entry

| Field | Value |
|---|---|
| Decision date | 2027-03-14 (formal biweekly review) |
| Phase | Cut · week 3 (approved 2027-02-21) |
| Relevant data | Trend −1.3 lb/wk (3-wk avg −1.2); recovery 49% vs 63% baseline; HRV −13%; sleep 6.5 h; deadlift RPE 8→9 at the same load; evening hunger; 7/7 days accounted (1 estimated) |
| Reason | Faster-than-planned loss + performance and recovery decline → likely training-day under-fueling (sleep a confound) |
| Previous targets | v7: T 2,450/175/270/75 · R 2,150/175/195/75 · fiber 35 |
| Proposed targets | v8: T 2,610/175/310/75 · R unchanged |
| Expected outcome | 0.8–1.0 lb/wk; recovery ≥ 58%; deadlift RPE ~8 |
| Uncertainties | Launch-week sleep; single week; subjective RPE |
| User decision | **Approved** 2027-03-14 21:07 ET (passkey) · no edits |
| Effective date | 2027-03-15 |
| Follow-up | 2027-03-28 (next formal review) → `decision_outcome` auto-drafted with trend, recovery and RPE deltas |
| Actual outcome | *(pending)* |
