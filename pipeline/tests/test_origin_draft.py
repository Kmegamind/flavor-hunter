"""#210: one-time LLM draft of dish origins behind a 100-row owner spot check (AC-11-37, AC-11-38).

The model is a fake (no network). Neutral places only (JP, NL, KR, MX; PLACE DATA RULE).
"""

import csv
import json

import pytest

from flavor_pipeline import origin_draft as od

PLACES = {"JP": "Japan", "NL": "Netherlands", "KR": "Korea", "MX": "Mexico"}
DISHES = [
    od.DishIn("D-1/ref", "Taco rice", "JP", "Japan", "Japan", "Okinawa", "main"),
    od.DishIn("D-2/ref", "Stamppot", "NL", "Netherlands", "Benelux", "National", "main"),
    od.DishIn("D-3/ref", "Kimchi taco", "NL", "Netherlands", "Benelux", "National", "main",
              fixed_kind="fusion", fixed_inspired_by=("KR", "MX")),
]
STORY = "Cooks near a base in the 1980s piled taco beef, lettuce and cheese on rice. It became a local lunch."
BLURB = "A 1980s plate of spiced taco beef, lettuce, tomato and cheese piled on hot rice."


def fake_model(answers):
    calls = []

    def complete(messages):
        calls.append(messages)
        return {"dishes": answers}
    return complete, calls


def test_prompt_demands_facts_shared_for_contested_origins_and_only_known_place_codes():
    msgs = od.build_messages(DISHES, PLACES)
    system, user = msgs[0]["content"], json.loads(msgs[1]["content"])
    for phrase in ("food writer", "factual", "shared", "political", "national identity", "place codes"):
        assert phrase in system.lower()
    assert all(code in system for code in PLACES)
    assert [d["dish"] for d in user["dishes"]] == ["Taco rice", "Stamppot", "Kimchi taco"]
    assert user["dishes"][2]["kind"] == "fusion" and user["dishes"][2]["inspired_by"] == ["KR", "MX"]
    assert "kind" not in user["dishes"][0]


def test_prompt_carries_dish_facts_only():
    msgs = od.build_messages(DISHES, PLACES)
    assert [m["role"] for m in msgs] == ["system", "user"]
    assert "D-1/ref" not in json.dumps(msgs)  # catalog ids stay out; the reply uses the batch position
    keys = {k for d in json.loads(msgs[1]["content"])["dishes"] for k in d}
    assert keys == {"id", "dish", "place", "place_code", "area", "cuisine_region", "course", "kind", "inspired_by"}


def test_draft_keeps_only_rows_that_follow_the_rules():
    complete, calls = fake_model([
        {"id": 1, "kind": "fusion", "inspired_by": ["mx"], "story": STORY, "blurb": BLURB},
        {"id": 2, "kind": "traditional", "inspired_by": [], "story": None, "blurb": BLURB},
        {"id": 3, "kind": "modern", "inspired_by": ["KR"], "story": STORY, "blurb": BLURB},  # seed says fusion
        {"id": 9, "kind": "fusion", "inspired_by": ["KR"], "story": STORY, "blurb": BLURB},
    ])
    rows, step = od.draft(DISHES, complete, PLACES, batch_size=10)
    assert len(calls) == 1
    assert rows == [{"dish_id": "D-1/ref", "source": "llm_draft", "origin_kind": "fusion", "inspired_by": ["MX"],
                     "origin_story": STORY, "origin_blurb": BLURB, "model": od.MODEL,
                     "prompt_version": od.PROMPT_VERSION}]
    assert step.dropped == {"kind_differs_from_seed": 1, "traditional_with_blurb": 1, "unknown_id": 1}


def test_draft_drops_unknown_place_codes_and_contested_text():
    complete, _ = fake_model([
        {"id": 1, "kind": "fusion", "inspired_by": ["XT"], "story": STORY, "blurb": BLURB},
        {"id": 2, "kind": "shared", "inspired_by": ["NL", "JP"], "story": "Its origin is disputed.", "blurb": BLURB},
    ])
    rows, step = od.draft(DISHES[:2], complete, PLACES)
    assert rows == [] and step.dropped == {"contested_or_political": 1, "unknown_place_code": 1}


def test_a_failed_batch_drops_only_its_dishes():
    def complete(messages):
        raise RuntimeError("network")
    rows, step = od.draft(DISHES, complete, PLACES, batch_size=2)
    assert rows == [] and step.dropped == {"batch_failed": 3}


def _drafts(n_by_kind):
    rows, dishes = [], []
    for kind, n in n_by_kind.items():
        for i in range(n):
            did = f"{kind}-{i}"
            dishes.append(od.DishIn(did, f"Dish {did}", "JP", "Japan", "Japan", "National", "main"))
            rows.append({"dish_id": did, "source": "llm_draft", "origin_kind": kind,
                         "inspired_by": [] if kind == "traditional" else ["KR", "MX"],
                         "origin_story": STORY, "origin_blurb": None if kind == "traditional" else BLURB,
                         "model": od.MODEL, "prompt_version": od.PROMPT_VERSION})
    return rows, dishes


def test_spot_check_oversamples_the_rare_kinds_and_is_seeded():
    drafts, dishes = _drafts({"traditional": 300, "fusion": 30, "diaspora": 4, "shared": 12})
    s1 = od.spot_check_rows(drafts, dishes, n=40, seed=1)
    assert s1 == od.spot_check_rows(drafts, dishes, n=40, seed=1) and len(s1) == 40
    kinds = [r["origin_kind"] for r in s1]
    assert kinds.count("diaspora") == 4 and kinds.count("fusion") >= 10 and kinds.count("shared") >= 10
    assert list(s1[0]) == od.SHEET_COLUMNS and all(r["verdict"] == "" for r in s1)
    assert s1[0]["inspired_by"] in ("", "KR;MX")


def _write(draft_dir, drafts, sheet):
    draft_dir.mkdir(parents=True, exist_ok=True)
    (draft_dir / od.DRAFTS_FILE).write_text(json.dumps(drafts), encoding="utf-8")
    if sheet is not None:
        with (draft_dir / od.SHEET_FILE).open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=od.SHEET_COLUMNS)
            w.writeheader()
            w.writerows(sheet)


@pytest.mark.parametrize(("verdicts", "status", "loaded"), [
    (None, "spot_check_missing", 0),
    (["ok", ""], "spot_check_incomplete", 0),
    (["ok", "wrong"], "spot_check_failed", 0),
    (["ok", "OK"], "approved", 4),
])
def test_gate_publishes_nothing_until_a_clean_complete_spot_check(tmp_path, verdicts, status, loaded):
    drafts, dishes = _drafts({"traditional": 3, "fusion": 1})
    sheet = None
    if verdicts is not None:
        sheet = od.spot_check_rows(drafts, dishes, n=2, seed=1)
        for r, v in zip(sheet, verdicts, strict=True):
            r["verdict"] = v
    _write(tmp_path, drafts, sheet)
    rows, step = od.gate(tmp_path)
    assert step.notes["status"] == status and len(rows) == loaded
    if status == "approved":
        assert list(rows[0]) == od.DRAFT_COLUMNS
        assert step.notes["spot_check"]["upper_bound_95"] == 0.7764


def test_gate_refuses_a_sheet_edited_after_the_draft(tmp_path):
    drafts, dishes = _drafts({"fusion": 3})
    sheet = od.spot_check_rows(drafts, dishes, n=2, seed=1)
    for r in sheet:
        r["verdict"] = "ok"
    sheet[0]["origin_story"] = "edited"
    _write(tmp_path, drafts, sheet)
    rows, step = od.gate(tmp_path)
    assert rows == [] and step.notes["status"] == "spot_check_does_not_match_drafts"


def test_draft_command_is_one_time_and_needs_the_key(tmp_path, monkeypatch):
    drafts, _ = _drafts({"fusion": 1})
    _write(tmp_path / od.DRAFT_DIR, drafts, None)
    with pytest.raises(SystemExit, match="already exist"):
        od.main(["draft", "--external-dir", str(tmp_path)])
    monkeypatch.delenv(od.API_KEY_VAR, raising=False)
    with pytest.raises(SystemExit, match=od.API_KEY_VAR):
        od.main(["draft", "--external-dir", str(tmp_path / "fresh")])


def test_status_prints_the_gate(tmp_path, capsys):
    assert od.main(["status", "--external-dir", str(tmp_path)]) == 0
    assert json.loads(capsys.readouterr().out)["status"] == "no_drafts"
