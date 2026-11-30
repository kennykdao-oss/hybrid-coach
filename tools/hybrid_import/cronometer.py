"""Cronometer 'Daily Summary' CSV export -> HYBRID batch.

The export has one 'Total' row per day plus meal-group rows (Breakfast, Lunch, ... ). Only Total rows are used;
summing every row would double-count (audit §7). Meal rows are used only to cross-check the Total.
"""
import csv, datetime as dt

from .common import Batch, check_file, file_sha256, parse_number

FIELDS = {"protein_g": "Protein (g)", "carbs_g": "Carbs (g)", "fat_g": "Fat (g)", "fiber_g": "Fiber (g)", "water_ml": "Water (g)",
          "sat_fat_g": "Saturated (g)", "sodium_mg": "Sodium (mg)", "alcohol_g": "Alcohol (g)"}
CLEARLY_PARTIAL_KCAL = 500


def parse(path: str, today: dt.date | None = None) -> Batch:
    check_file(path, (".csv",))
    today = today or dt.date.today()
    b = Batch("cronometer_csv", path.rsplit("/", 1)[-1], file_sha256(path))
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise SystemExit("Empty CSV.")
    cols = rows[0].keys()
    energy = "Energy (kcal)" if "Energy (kcal)" in cols else "Energy (kJ)" if "Energy (kJ)" in cols else None
    if "Date" not in cols or "Group" not in cols or not energy:
        raise SystemExit("Not a Cronometer Daily Summary export (needs Date, Group, Energy columns). Export it with meal groups enabled.")
    to_kcal = (lambda x: x) if energy == "Energy (kcal)" else (lambda x: x / 4.184)

    totals, meals = {}, {}
    for i, r in enumerate(rows, start=2):
        d = r["Date"].strip()
        try:
            dt.date.fromisoformat(d)
        except ValueError:
            b.issue(source_ref=f"row {i}", field="date", raw_value=d[:40], issue="non_numeric", detail="Unreadable date; row skipped")
            continue
        if r["Group"].strip().strip('"') == "Total":
            totals[d] = (i, r)
        else:
            k, _, _ = parse_number(r.get(energy))
            if k is not None:
                meals[d] = meals.get(d, 0.0) + k

    for d, (i, r) in sorted(totals.items()):
        k, kind, _ = parse_number(r.get(energy))
        if k is None or k == 0:
            continue  # nothing logged that day: missing, not zero
        kcal = to_kcal(k)
        vals = {}
        for f, col in FIELDS.items():
            v, _, _ = parse_number(r.get(col)) if col in cols else (None, None, None)
            vals[f] = v
        if d in meals and abs(meals[d] - k) > 5:
            b.issue(source_ref=f"row {i}", local_date=d, field="kcal", raw_value=str(k), issue="conflict",
                    detail=f"Total row ({k:.0f}) differs from the sum of meal rows ({meals[d]:.0f})")
        date = dt.date.fromisoformat(d)
        if date >= today - dt.timedelta(days=1):
            completeness = "provisional"
        elif kcal < CLEARLY_PARTIAL_KCAL:
            completeness = "needs_review"
            b.issue(source_ref=f"row {i}", local_date=d, field="kcal", raw_value=f"{kcal:.0f}", issue="partial_day",
                    detail=f"Under {CLEARLY_PARTIAL_KCAL} kcal logged; likely a partially logged day", proposed_value="partial")
        else:
            completeness = "complete"
        b.add({"type": "nutrition_day", "external_id": f"cr:nut:{d}", "local_date": d, "completeness": completeness,
               "source_ref": f"row {i}", "kcal": round(kcal, 1), **{f: (round(v, 2) if v is not None else None) for f, v in vals.items()}})
    return b
