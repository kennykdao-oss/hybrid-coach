"""PHAMISHED-format coaching workbook -> HYBRID batch.

Layout (see private/HISTORICAL_AUDIT.md §1): sheet 'Nutrition', header rows 1-3, then weekly blocks of
[optional label row] + 7 day rows + 'Week N Averages'. Dates after the first are formulas; cached values are used.
Hidden rows are read. Nothing is invented: missing markers stay missing and suspect values are flagged for review.
"""
import datetime as dt
import openpyxl

from .common import Batch, check_file, file_sha256, parse_number

SHEET = "Nutrition"
COL = dict(date=1, weight=2, kcal=3, carbs=4, fat=5, protein=6, stress=7, steps=8, sleep=9,
           t_kcal=10, t_carbs=11, t_fat=12, t_protein=13, coach=14, client=15)
STRESS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
LIMITS = dict(weight=(80, 400), kcal=(0, 6000), protein=(0, 400), carbs=(0, 900), fat=(0, 300), steps=(0, 80000), sleep=(0, 14))


def ref(col: int, row: int) -> str:
    return f"{SHEET}!{openpyxl.utils.get_column_letter(col)}{row}"


def parse(path: str) -> Batch:
    check_file(path, (".xlsx",))
    wb = openpyxl.load_workbook(path, data_only=True, read_only=False)  # data_only: cached values, formulas never evaluated
    if SHEET not in wb.sheetnames:
        raise SystemExit(f"Sheet '{SHEET}' not found; is this a PHAMISHED-format workbook?")
    ws = wb[SHEET]
    b = Batch("workbook", path.rsplit("/", 1)[-1], file_sha256(path))

    # ---- header context (treated as historical data, never as instructions) ----
    for cell, title in [("A1", "Client header"), ("C1", "Starting weight (2022)"), ("D1", "Ideal body weight (coach)"), ("E1", "Original goal statement"),
                        ("M1", "Weigh-in instruction"), ("B2", "Coaching start date"), ("C2", "Height"), ("D2", "Coach maintenance note"),
                        ("J2", "Goal dates"), ("N2", "Check-in day")]:
        v = ws[cell].value
        if v is not None:
            b.add({"type": "context", "external_id": f"wb:hdr:{cell}", "kind": "historical_profile", "title": title,
                   "body": v.date().isoformat() if isinstance(v, dt.datetime) else str(v)[:5000], "source_ref": f"{SHEET}!{cell}"})
    b.issue(source_ref=f"{SHEET}!B3", field="weight", raw_value="Weight (lb/kg)", issue="unit_inferred",
            detail="Header allows lb or kg; all values are 150–200, so imported as lb.")
    if "Tips" in wb.sheetnames:
        for row in wb["Tips"].iter_rows(min_col=1, max_col=1):
            c = row[0]
            if isinstance(c.value, str) and c.value.strip() and c.row > 1:
                b.add({"type": "context", "external_id": f"wb:tip:{c.row}", "kind": "former_coach_tip", "title": c.value.strip()[:120],
                       "body": c.value.strip()[:5000], "source_ref": f"Tips!A{c.row}"})

    # ---- day rows ----
    label, label_row = None, None
    tgt_runs = []  # [(start_date, key or None, row)]
    for r in range(4, ws.max_row + 1):
        a = ws.cell(r, 1).value
        if isinstance(a, str):
            if "Averages" in a:
                continue
            label, label_row = a.strip(), r
            continue
        if not isinstance(a, dt.datetime):
            continue
        d = a.date().isoformat()
        if label_row is not None:
            b.add({"type": "context", "external_id": f"wb:label:{label_row}", "kind": "historical_week_label", "title": label[:200],
                   "start_date": d, "end_date": (a.date() + dt.timedelta(days=6)).isoformat(), "source_ref": f"{SHEET}!A{label_row}"})
            label_row = None
        val = lambda k: ws.cell(r, COL[k]).value

        def num(k, field):
            v, kind, prop = parse_number(val(k))
            if kind:
                b.issue(source_ref=ref(COL[k], r), local_date=d, field=field, raw_value=str(val(k))[:200], issue=kind,
                        detail="Not a valid number", proposed_value=prop)
            return v, bool(kind)

        # weight (lb)
        w, w_bad = num("weight", "weight")
        if w is not None:
            ok = LIMITS["weight"][0] <= w <= LIMITS["weight"][1]
            if not ok:
                b.issue(source_ref=ref(COL["weight"], r), local_date=d, field="weight", raw_value=str(w), issue="out_of_range")
            b.add({"type": "weight", "external_id": f"wb:weight:{d}", "local_date": d, "value": w, "unit": "lb", "fasted": True,
                   "source_ref": ref(COL["weight"], r), "status": "ok" if ok else "needs_review"})

        # intake
        vals, bad = {}, False
        for k, f in [("kcal", "kcal"), ("protein", "protein_g"), ("carbs", "carbs_g"), ("fat", "fat_g")]:
            v, kb = num(k, f)
            vals[f], bad = v, bad or kb
        if any(v is not None for v in vals.values()) or bad:
            completeness = "complete"
            for k, f in [("kcal", "kcal"), ("protein", "protein_g"), ("carbs", "carbs_g"), ("fat", "fat_g")]:
                v = vals[f]
                if v is not None and not (LIMITS[k][0] <= v <= LIMITS[k][1]):
                    others = {**vals, f: v / 10}
                    plausible = all(x is not None for x in others.values()) and abs(others["kcal"] - (4 * others["protein_g"] + 4 * others["carbs_g"] + 9 * others["fat_g"])) / others["kcal"] < 0.15
                    b.issue(source_ref=ref(COL[k], r), local_date=d, field=f, raw_value=str(v), issue="typo_suspected",
                            detail="Outside plausible range; looks like a decimal slip" if plausible else "Outside plausible range",
                            proposed_value=str(round(v / 10, 1)) if plausible else None)
                    completeness = "needs_review"
            if bad:
                completeness = "needs_review"
            if completeness == "complete":
                if None in vals.values():
                    completeness = "partial"
                else:
                    est = 4 * vals["protein_g"] + 4 * vals["carbs_g"] + 9 * vals["fat_g"]
                    gap = (vals["kcal"] - est) / est if est else 0
                    if gap < -0.5:
                        b.issue(source_ref=ref(COL["kcal"], r), local_date=d, field="kcal", raw_value=str(vals["kcal"]), issue="partial_day",
                                detail=f"Calories far below the {round(est)} kcal implied by the macros; likely a partial copy", proposed_value="partial")
                        completeness = "needs_review"
                    elif abs(gap) > 0.25:
                        b.issue(source_ref=ref(COL["kcal"], r), local_date=d, field="kcal", raw_value=str(vals["kcal"]), issue="typo_suspected",
                                detail=f"Calories differ from macro-implied {round(est)} kcal by {round(gap * 100)}%", proposed_value=str(round(est)))
                        completeness = "needs_review"
            b.add({"type": "nutrition_day", "external_id": f"wb:nut:{d}", "local_date": d, "completeness": completeness,
                   "source_ref": f"{SHEET}!C{r}:F{r}", **vals})

        # daily metrics
        for k, metric in [("steps", "steps"), ("sleep", "sleep_hours")]:
            v, _ = num(k, metric)
            if v is None:
                continue
            if not (LIMITS[k][0] <= v <= LIMITS[k][1]):
                b.issue(source_ref=ref(COL[k], r), local_date=d, field=metric, raw_value=str(v), issue="out_of_range")
                continue
            b.add({"type": "daily_metric", "external_id": f"wb:{metric}:{d}", "local_date": d, "metric": metric, "value": v, "source_ref": ref(COL[k], r)})
        s = val("stress")
        if isinstance(s, str) and s.strip().lower() in STRESS:
            b.add({"type": "daily_metric", "external_id": f"wb:peak_stress:{d}", "local_date": d, "metric": "peak_stress",
                   "value": STRESS[s.strip().lower()], "source_ref": ref(COL["stress"], r)})
        elif isinstance(s, (int, float)) and 1 <= s <= 5:
            b.add({"type": "daily_metric", "external_id": f"wb:peak_stress:{d}", "local_date": d, "metric": "peak_stress", "value": float(s), "source_ref": ref(COL["stress"], r)})

        # targets (grams; kcal is derived, so the cached J value is not used)
        tv = [val("t_protein"), val("t_carbs"), val("t_fat")]
        if any(isinstance(x, str) and x.strip() and x.strip() != "-" for x in tv + [val("t_kcal")]):
            txt = " ".join(str(x) for x in [val("t_kcal"), val("t_carbs"), val("t_fat"), val("t_protein")] if x is not None)
            b.issue(source_ref=f"{SHEET}!J{r}:M{r}", local_date=d, field="targets", raw_value=txt[:200], issue="text_in_numeric",
                    detail="Text in the target columns; stored as a note, no target for this day")
            b.add({"type": "note", "external_id": f"wb:tnote:{d}", "author": "former_coach", "local_date": d, "body": txt, "source_ref": f"{SHEET}!J{r}"})
            key = None
        else:
            nums = [parse_number(x)[0] for x in tv]
            key = tuple(nums) if all(x is not None for x in nums) else (("partial",) + tuple(nums) if any(x is not None for x in nums) else None)
        if not tgt_runs or tgt_runs[-1][1] != key:
            tgt_runs.append((d, key, r))

        # weekly comments (top-left cell of merged ranges)
        for k, author in [("coach", "former_coach"), ("client", "client")]:
            t = val(k)
            if isinstance(t, str) and t.strip():
                b.add({"type": "note", "external_id": f"wb:{k}:{ref(COL[k], r)}", "author": author, "local_date": d,
                       "body": t.strip(), "source_ref": ref(COL[k], r)})

    # ---- target versions (runs of identical daily targets; refeed days become one-day versions) ----
    last_date = None
    for i, (start, key, row) in enumerate(tgt_runs):
        end = tgt_runs[i + 1][0] if i + 1 < len(tgt_runs) else None
        if key is None or key[0] == "partial":
            if key is not None:
                b.issue(source_ref=f"{SHEET}!K{row}:M{row}", local_date=start, field="targets", raw_value=str(key[1:]), issue="non_numeric",
                        detail="Only some target macros present; not imported as a target version")
            continue
        p, c, f = key
        b.add({"type": "target_version", "external_id": f"wb:target:{start}", "effective_from": start, "effective_to": end, "day_type": "all",
               "protein_g": p, "carbs_g": c, "fat_g": f, "source_ref": f"{SHEET}!K{row}:M{row}",
               "note": "Historical single daily target (former coach)"})
    return b
