"""#175: one-time LLM draft of native names for dishes Wikidata has none for, behind a human spot-check gate
(AC-11-07, AC-08-22). The LLM is mocked; native text is written as Unicode escapes."""

import csv
import json

import pytest

from flavor_pipeline import native_draft as nd

DISHES = [
    nd.DishIn("D-1/ref", "Khao man gai", "Thailand", "Southeast Asia"),
    nd.DishIn("D-2/ref", "Fish and chips", "United Kingdom", "Western Europe"),
    nd.DishIn("D-3/ref", "Jjajangmyeon", "South Korea", "East Asia"),
    nd.DishIn("D-4/ref", "Mapo tofu", "China", "East Asia"),
]
KHAO_MAN_GAI = "\u0e02\u0e49\u0e32\u0e27\u0e21\u0e31\u0e19\u0e44\u0e01\u0e48"
JJAJANGMYEON = "\uc9dc\uc7a5\uba74"


def fake_model(answers):
    calls = []

    def complete(messages):
        calls.append(messages)
        return {"dishes": answers}
    return complete, calls


def test_prompt_carries_dish_names_and_places_only():
    msgs = nd.build_messages(DISHES[:2])
    text = json.dumps(msgs, ensure_ascii=False)
    assert "Khao man gai" in text and "Thailand" in text and "BCP 47" in text
    assert "D-1/ref" not in text  # catalog ids stay out of the prompt; the reply uses the batch position


def test_draft_keeps_only_names_that_pass_the_native_name_rule():
    complete, calls = fake_model([
        {"id": 1, "native_name": KHAO_MAN_GAI, "lang": "th"},
        {"id": 2, "native_name": None, "lang": None},                 # English dish: no native name
        {"id": 3, "native_name": "Jajangmyeon", "lang": "ko"},       # Latin under ko: script mismatch
        {"id": 4, "native_name": "Mapo tofu", "lang": "zh"},          # same as the English name
        {"id": 9, "native_name": JJAJANGMYEON, "lang": "ko"},         # not in the batch
    ])
    rows, step = nd.draft(DISHES, complete, batch_size=10)
    assert len(calls) == 1
    assert [(r["dish_id"], r["lang"], r["native_name"], r["source"]) for r in rows] == [
        ("D-1/ref", "th", KHAO_MAN_GAI, "llm_draft")]
    assert rows[0]["model"] == nd.MODEL and rows[0]["prompt_version"] == nd.PROMPT_VERSION
    assert step.dropped == {"no_native_name": 1, "script_does_not_match_language": 1,
                            "same_as_english_name": 1, "unknown_id": 1}


def test_draft_batches_requests():
    complete, calls = fake_model([])
    nd.draft(DISHES, complete, batch_size=3)
    assert len(calls) == 2


def _drafts(n_by_region):
    rows, dishes = [], []
    for region, n in n_by_region.items():
        for i in range(n):
            did = f"{region}-{i}"
            dishes.append(nd.DishIn(did, f"Dish {did}", "Place", region))
            rows.append({"dish_id": did, "source": "llm_draft", "lang": "th", "native_name": KHAO_MAN_GAI,
                         "model": nd.MODEL, "prompt_version": nd.PROMPT_VERSION})
    return rows, dishes


def test_spot_check_sample_is_stratified_by_region_and_seeded():
    drafts, dishes = _drafts({"A": 30, "B": 6, "C": 1})
    s1 = nd.spot_check_rows(drafts, dishes, n=10, seed=1)
    s2 = nd.spot_check_rows(drafts, dishes, n=10, seed=1)
    assert s1 == s2 and len(s1) == 10
    regions = [r["region"] for r in s1]
    assert {"A", "B", "C"} <= set(regions) and regions.count("A") > regions.count("B")
    assert all(r["verdict"] == "" for r in s1) and list(s1[0]) == nd.SHEET_COLUMNS


def _write(draft_dir, drafts, sheet):
    draft_dir.mkdir(parents=True, exist_ok=True)
    (draft_dir / nd.DRAFTS_FILE).write_text(json.dumps(drafts), encoding="utf-8")
    if sheet is not None:
        with (draft_dir / nd.SHEET_FILE).open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=nd.SHEET_COLUMNS)
            w.writeheader()
            w.writerows(sheet)


@pytest.mark.parametrize(("verdicts", "status", "loaded"), [
    (None, "spot_check_missing", 0),
    (["ok", ""], "spot_check_incomplete", 0),
    (["ok", "maybe"], "spot_check_incomplete", 0),
    (["ok", "wrong"], "spot_check_failed", 0),
    (["ok", "OK"], "approved", 4),
])
def test_gate_loads_drafts_only_after_a_clean_complete_spot_check(tmp_path, verdicts, status, loaded):
    drafts, dishes = _drafts({"A": 3, "B": 1})
    sheet = None
    if verdicts is not None:
        sheet = nd.spot_check_rows(drafts, dishes, n=2, seed=1)
        for r, v in zip(sheet, verdicts, strict=True):
            r["verdict"] = v
    _write(tmp_path, drafts, sheet)
    rows, step = nd.gate(tmp_path)
    assert step.notes["status"] == status
    assert len(rows) == loaded and step.rows_out == loaded
    if status == "approved":
        assert list(rows[0]) == nd.DRAFT_COLUMNS
        assert step.notes["spot_check"] == {"checked": 2, "wrong": 0, "upper_bound_95": 0.7764}


def test_gate_refuses_a_sheet_that_does_not_match_the_drafts(tmp_path):
    drafts, dishes = _drafts({"A": 3})
    sheet = nd.spot_check_rows(drafts, dishes, n=2, seed=1)
    for r in sheet:
        r["verdict"] = "ok"
    sheet[0]["native_name"] = "edited"
    _write(tmp_path, drafts, sheet)
    rows, step = nd.gate(tmp_path)
    assert rows == [] and step.notes["status"] == "spot_check_does_not_match_drafts"


def test_gate_without_drafts_loads_nothing(tmp_path):
    rows, step = nd.gate(tmp_path / "missing")
    assert rows == [] and step.notes["status"] == "no_drafts"


def test_draft_command_is_one_time(tmp_path, monkeypatch):
    drafts, _ = _drafts({"A": 1})
    _write(tmp_path / nd.DRAFT_DIR, drafts, None)
    with pytest.raises(SystemExit, match="already exist"):
        nd.main(["draft", "--external-dir", str(tmp_path)])
