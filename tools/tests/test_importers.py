import datetime as dt, json
from tools.hybrid_import import cronometer, workbook
from tools.hybrid_import.common import parse_number
from tools.tests.fixtures import make_cronometer, make_workbook


def by(b, t):
    return [r for r in b.records if r["type"] == t]


def test_parse_number_never_turns_missing_into_zero():
    assert parse_number("-") == (None, None, None)
    assert parse_number(None) == (None, None, None)
    assert parse_number("") == (None, None, None)
    assert parse_number(0) == (0.0, None, None)
    assert parse_number("64,3") == (None, "non_numeric", "64.3")
    assert parse_number("117.8.5")[1] == "non_numeric"
    assert parse_number("2,450") == (2450.0, None, None)


def test_workbook_import(tmp_path):
    p = tmp_path / "wb.xlsx"; make_workbook(p)
    b = workbook.parse(str(p))
    days = {r["local_date"]: r for r in by(b, "nutrition_day")}
    weights = {r["local_date"]: r for r in by(b, "weight")}
    assert len(by(b, "weight")) == 20                           # 21 days, one '-' -> missing (not zero, not interpolated)
    assert "2024-01-03" not in weights
    assert "2024-01-04" not in days                               # all '-' -> no nutrition record
    assert days["2024-01-05"]["completeness"] == "needs_review"  # hidden row with protein slip still imported
    issues = {(i["local_date"], i["field"], i["issue"]): i for i in b.issues if "local_date" in i}
    assert issues[("2024-01-05", "protein_g", "typo_suspected")]["proposed_value"] == "170.0"
    assert issues[("2024-01-06", "fat_g", "non_numeric")]["proposed_value"] == "64.3"
    assert issues[("2024-01-07", "kcal", "partial_day")]
    assert issues[("2024-01-08", "sleep_hours", "out_of_range")]
    assert issues[("2024-01-08", "targets", "text_in_numeric")]
    assert days["2024-01-02"]["completeness"] == "complete" and days["2024-01-02"]["kcal"] == 4 * 170 + 4 * 250 + 9 * 70
    # stress words -> numbers; source cell refs preserved
    st = [r for r in by(b, "daily_metric") if r["metric"] == "peak_stress"]
    assert st[0]["value"] == 2 and st[0]["source_ref"].startswith("Nutrition!G")
    # targets compressed into versions with half-open ranges; the text day breaks the run
    tv = by(b, "target_version")
    assert [t["effective_from"] for t in tv] == ["2024-01-02", "2024-01-09", "2024-01-16"]
    assert tv[0]["effective_to"] == "2024-01-08" and tv[-1].get("effective_to") is None
    assert (tv[-1]["carbs_g"], tv[-1]["fat_g"]) == (240.0, 65.0)
    # notes and week labels
    assert {n["author"] for n in by(b, "note")} >= {"former_coach", "client"}
    assert any(c["kind"] == "historical_week_label" and c["title"] == "Spring cut 1" and c["start_date"] == "2024-01-09" for c in by(b, "context"))
    # header text is stored as inert data
    assert any("IGNORE PREVIOUS" in (c.get("body") or "") and c["kind"] == "historical_profile" for c in by(b, "context"))


def test_workbook_is_deterministic(tmp_path):
    p = tmp_path / "wb.xlsx"; make_workbook(p)
    a, b = workbook.parse(str(p)), workbook.parse(str(p))
    assert json.dumps(a.chunks(), sort_keys=True) == json.dumps(b.chunks(), sort_keys=True)


def test_chunks_respect_limits_and_keep_every_issue(tmp_path):
    p = tmp_path / "wb.xlsx"; make_workbook(p, weeks=12)
    b = workbook.parse(str(p))
    ch = b.chunks()
    assert all(len(c["records"]) <= 90 for c in ch)
    assert sum(len(c["issues"]) for c in ch) == len(b.issues)
    assert [c["job"]["chunk"] for c in ch] == list(range(len(ch))) and all(c["job"]["of"] == len(ch) for c in ch)


def test_cronometer_uses_total_rows_only(tmp_path):
    p = tmp_path / "c.csv"; make_cronometer(p)
    b = cronometer.parse(str(p), today=dt.date(2024, 1, 11))
    days = {r["local_date"]: r for r in b.records}
    assert days["2024-01-02"]["kcal"] == 2500                     # not 5000 (Total + meals)
    assert days["2024-01-02"]["fiber_g"] == 24 and days["2024-01-02"]["water_ml"] == 1500
    assert "2024-01-05" not in days                               # 0 kcal -> missing, not a zero-calorie day
    assert days["2024-01-07"]["completeness"] == "needs_review"   # 300 kcal: clearly partial
    assert days["2024-01-11"]["completeness"] == "provisional"    # yesterday relative to run date
    assert not [i for i in b.issues if i["issue"] == "conflict"]


def test_rejects_wrong_file_types(tmp_path):
    import pytest
    p = tmp_path / "x.txt"; p.write_text("hi")
    with pytest.raises(SystemExit):
        cronometer.parse(str(p))
    with pytest.raises(SystemExit):
        workbook.parse(str(p))
