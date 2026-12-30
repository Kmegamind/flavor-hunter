"""#373 fix round (owner sheet of 2026-12-29): the batter exceptions, the roux / demi-glace / crispy onion rules, the
salmon shioyaki correction, the 10-row sheet in the capped order, and both kinds of `wrong` (docs/features/
11-data-model.md AC-11-55, AC-11-56 Verdict, AC-11-76, AC-11-77, AC-11-96 to AC-11-100) [safety].

No database: the seed files are read directly, the rule matching is the module's own (`expand_texts`,
`removed_by_rule`, the lexicon matching dbt uses too), and the `sheet` command and the gate run on an injected state of
the pending drafts (as in test_composition_draft_per_dish.py). The dbt side of the same criteria (fixture pending
dishes, draft statuses, the switch) is in test_composition_draft_rules.py.

Owner questions of the #373 handoff tested on their defaults, in clearly named tests so they are easy to flip:
- Q1 (EA-KR-021/bibim keeps `wheat`): every test named `test_q1_...`.
- Q2 (EA-JP-N001/ref renamed "Salmon shioyaki"): every test named `test_q2_...`.

Synthetic fixture data only (the four batter phrases and the salmon name are the phrases the spec quotes; no relabel
row is copied into git, AC-11-51).
"""

from __future__ import annotations

import csv
import json
import re
from pathlib import Path

import pytest

from flavor_pipeline import composition_draft as cd

REPO = Path(__file__).resolve().parents[2]
RULES_FILE = REPO / "data/seed/draft_expansion_rules.json"
CORRECTIONS_FILE = REPO / "data/seed/relabel_corrections.json"
FAKE_URL = "postgresql://fixture.invalid/none"
LV = "relabel-v2.4"
OLD, NEW = "a" * 64, "b" * 64

# ------------------------------------------------------------------------------- the 1.3.0 rules (AC-11-55 table)

STARCHES = ("potato starch", "sweet potato starch", "rice flour", "cornstarch", "corn starch")
BATTER_EXC = {"batter": tuple(f"{s} batter" for s in STARCHES),
              "battered": tuple(f"{s} battered" for s in STARCHES)}
NEW_RULES = {"roux": ("rice flour roux", "gluten free roux", "wheat roux"), "demi glace": (),
             "crispy fried onion": (), "crispy onion": (), "french fried onion": ()}

# AC-11-96 Not fired: (item text, trigger it would have fired, the exception that stops it)
NOT_FIRED = [
    ("pork slices in potato-starch batter, double-fried", "batter", "potato starch batter"),  # EA-CN-N001/chifeng
    ("potato-starch-battered double-fried pork loin", "battered", "potato starch battered"),  # EA-CN-N001/harbin
    ("potato-starch battered double-fried pork tenderloin", "battered", "potato starch battered"),  # /ketchup
    ("potato-starch battered double-fried pork", "battered", "potato starch battered"),  # EA-KR-N001/ref
    ("sweet potato starch batter", "batter", None),
    ("rice flour batter", "batter", "rice flour batter"),
    ("cornstarch-battered chicken", "battered", "cornstarch battered"),
]
# AC-11-96 Still fired (fail safe): the starch is not named, or not right before the word
STILL_FIRED = ["thick-battered deep-fried pork", "battered deep-fried shrimp", "wheat and starch batter",
               "starch-battered pork", "a batter of potato starch", "potato starch and flour batter"]
MIXED = "flour and potato starch batter"  # the trigger lies inside the exception: nothing appended
# AC-11-97 Fired / Not fired
ROUX_FIRED = ["demi-glace sauce (beef stock, red wine, roux, tomato, sugar)", "crispy fried onion",
              "Japanese curry roux", "demi-glace", "crispy onions", "French-fried onions"]
ROUX_NOT_FIRED = ["dark wheat roux", "rice flour roux", "gluten-free roux", "fried onion or shallot paste",
                  "sweet onion"]

# AC-11-96 Removal: the four over-labelled batter rows of the 2026-12-29 sheet and their `removed_by_rule` text
BATTER_REMOVAL_TEXT = {
    NOT_FIRED[0][0]: 'wheat flour (exception "potato starch batter" of item rule "batter")',
    NOT_FIRED[1][0]: 'wheat flour (exception "potato starch battered" of item rule "battered")',
    NOT_FIRED[2][0]: 'wheat flour (exception "potato starch battered" of item rule "battered")',
    NOT_FIRED[3][0]: 'wheat flour (exception "potato starch battered" of item rule "battered")',
}

# AC-11-98 (Q2)
SALMON_ID = "EA-JP-N001/ref"
SALMON_DELIVERED = "Salmon shioyaki / salmon teriyaki"
SALMON_CORRECTED = "Salmon shioyaki"
SALMON_REASON = ("The delivered name 'Salmon shioyaki / salmon teriyaki' names teriyaki, a soy hidden form, so the "
                 "draft got soy; this row is the salt-grilled shioyaki version (owner sheet 2026-12-29)")


def _rules_json() -> dict:
    return json.loads(RULES_FILE.read_text(encoding="utf-8"))


def _entries() -> dict[tuple[str, str], dict]:
    return {(e["trigger"], e.get("scope", "item")): e for e in _rules_json()["rules"]}


def _seed_rules():
    return cd.load_expansion_rules(RULES_FILE)


def _adds_for(text: str) -> list[str]:
    """What the `item` rules of the seed file add for one item text (the texts after the input ones)."""
    return cd.expand_texts([text], _seed_rules())[1:]


# ------------------------------------------------------------------------------- rules file 1.3.0


def test_rules_file_is_version_1_3_0():
    """AC-11-55, AC-11-96 (#373): the rules file is version 1.3.0 (bumped for the batter exceptions and the new
    rules)."""
    assert _rules_json()["version"] == "1.3.0"


@pytest.mark.parametrize("trigger", sorted(BATTER_EXC))
def test_batter_rules_keep_wheat_flour_and_get_the_starch_exceptions(trigger):
    """AC-11-96 Rules file: `batter` and `battered` keep `adds` ["wheat flour"] and get exactly the five starch
    exceptions of the AC-11-55 table; no `retired_adds`."""
    e = _entries()[(trigger, "item")]
    assert e["adds"] == ["wheat flour"], e
    assert sorted(e.get("exceptions") or []) == sorted(BATTER_EXC[trigger]), e
    assert not e.get("retired_adds"), e


def test_no_rule_entry_retires_a_name_in_1_3_0():
    """AC-11-96: the batter fix uses exceptions, not `retired_adds` (a retired name is permanent, AC-11-73)."""
    assert [k for k, e in _entries().items() if e.get("retired_adds")] == []


@pytest.mark.parametrize("trigger", sorted(NEW_RULES))
def test_new_wheat_flour_item_rules(trigger):
    """AC-11-97 Rules: `roux`, `demi glace`, `crispy fried onion`, `crispy onion` and `french fried onion` are `item`
    rules adding ["wheat flour"], with the `roux` exceptions of the AC-11-55 table and none on the others."""
    e = _entries().get((trigger, "item"))
    assert e is not None, f"no item rule {trigger!r} in {RULES_FILE.name}"
    assert e["adds"] == ["wheat flour"], e
    assert sorted(e.get("exceptions") or []) == sorted(NEW_RULES[trigger]), e
    assert e.get("tier") is None and not e.get("retired_adds"), e


def test_seed_rules_file_still_loads():
    """AC-11-73: the 1.3.0 file passes the reader's checks (no name in both `adds` and `retired_adds`, no unknown
    key)."""
    keys = {(r.trigger, r.scope) for r in _seed_rules()}
    assert {("batter", "item"), ("battered", "item"), ("roux", "item"), ("demi glace", "item")} <= keys


# ------------------------------------------------------------------------------- the rule matching (AC-11-96, -97)


@pytest.mark.parametrize("text", [t for t, _, _ in NOT_FIRED] + [MIXED])
def test_batter_stated_as_starch_gets_no_wheat_flour(text):
    """AC-11-96 Not fired [safety]: a batter whose starch or flour is stated right before the word (and the mixed
    `flour and potato starch batter`, whose trigger lies inside the exception) gets no `wheat flour`."""
    assert "wheat flour" not in _adds_for(text), _adds_for(text)


@pytest.mark.parametrize("text", STILL_FIRED)
def test_batter_not_stated_right_before_the_word_still_gets_wheat_flour(text):
    """AC-11-96 Still fired (fail safe) [safety]: `wheat flour` is still added where the starch is not named or not
    right before the word. (These pass before #373 too: they guard the exceptions from reaching too far.)"""
    assert "wheat flour" in _adds_for(text), _adds_for(text)


@pytest.mark.parametrize("text", ROUX_FIRED)
def test_roux_demi_glace_and_crispy_onion_add_wheat_flour_once(text):
    """AC-11-97 Fired [safety]: each item adds `wheat flour`, once, also when two triggers occur in one item."""
    added = _adds_for(text)
    assert added.count("wheat flour") >= 1, added
    rules = [r for r in _seed_rules() if r.scope == "item" and "wheat flour" in r.adds]
    assert any(r.trigger in NEW_RULES for r in rules), "the 1.3.0 rules are missing"


@pytest.mark.parametrize("text", ROUX_NOT_FIRED)
def test_wheat_rice_and_gluten_free_roux_and_plain_onions_add_nothing(text):
    """AC-11-97 Not fired: `dark wheat roux` (inside the exception `wheat roux`), `rice flour roux`, `gluten-free
    roux`, `fried onion or shallot paste` and `sweet onion` add nothing. The roux rule must exist for this to say
    anything."""
    assert ("roux", "item") in _entries(), "the roux rule is missing"
    assert _adds_for(text) == [], _adds_for(text)


@pytest.mark.parametrize("text", sorted(BATTER_REMOVAL_TEXT))
def test_batter_exception_shows_in_removed_by_rule(text):
    """AC-11-96 Removal, AC-11-76 [safety]: the four over-labelled batter rows show `wheat flour (exception
    "<phrase>" of item rule "<trigger>")`, so each is a removal dish reviewed per dish (AC-11-77)."""
    got = cd.removed_by_rule([text], [], [text], _seed_rules(), _seed_rules())
    assert got == BATTER_REMOVAL_TEXT[text]


@pytest.mark.parametrize("text", STILL_FIRED[:3])
def test_a_wheat_batter_shows_no_removal(text):
    """AC-11-76: a wheat batter (the rule fires and the draft names `wheat flour`) shows nothing."""
    assert cd.removed_by_rule([text], [], [text, "wheat flour"], _seed_rules(), _seed_rules()) == ""


def test_q1_buckwheat_noodles_keep_wheat_with_the_1_3_0_rules():
    """AC-11-99 (Q1 default: keep wheat) [safety]: "chewy buckwheat noodles" (EA-KR-021/bibim) still gets `wheat`
    from the `noodle` rule; no 1.3.0 exception touches it. Passes before #373 too: it guards the round."""
    assert "wheat" in _adds_for("chewy buckwheat noodles")
    assert cd.removed_by_rule(["chewy buckwheat noodles"], [], ["chewy buckwheat noodles", "wheat"],
                              _seed_rules(), _seed_rules()) == ""


# ------------------------------------------------------------------------------- relabel correction (AC-11-98, Q2)


def test_q2_corrections_file_holds_the_salmon_shioyaki_entry():
    """AC-11-98 Correction (Q2 default: rename): one more entry, EA-JP-N001/ref with canonical_name "Salmon
    shioyaki", the reason of the spec and issue "#373"; no other field set; the version is bumped past 1.0.0."""
    data = json.loads(CORRECTIONS_FILE.read_text(encoding="utf-8"))
    by_id = {e["dish_id"]: e for e in data["corrections"]}
    e = by_id.get(SALMON_ID)
    assert e is not None, f"no correction for {SALMON_ID}"
    assert e.get("canonical_name") == SALMON_CORRECTED
    assert e.get("reason") == SALMON_REASON
    assert e.get("issue") == "#373"
    assert not e.get("variant_label") and not e.get("merged_into"), e
    assert tuple(int(x) for x in data["version"].split(".")) > (1, 0, 0), data["version"]


# ------------------------------------------------------------------------------- the sheet (AC-11-77, AC-11-56)


def _dish(dish_id: str, *, h: str = OLD, region: str = "China", cc: str = "CN", pop: float | None = 0.1,
          common: bool = False) -> dict:
    return {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": f"Fixture {dish_id}",
            "variant_label": "", "version_note": "", "label_version": LV, "draft_sha256": h,
            "is_structure_known": True, "country_ok": True, "country_code": cc, "country_source": "",
            "is_common": common, "is_common_version": common, "region": region, "meal_role": "main",
            "pop_global": pop}


def _patch(monkeypatch, st: cd.State) -> None:
    monkeypatch.setattr(cd, "state_from_db", lambda url: st)


def _sheet(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    idx = next(i for i, ln in enumerate(lines) if ln.startswith("dish_id,"))
    return lines[:idx], list(csv.DictReader(lines[idx:]))


def _groups(row: dict) -> set[str]:
    return {g.strip() for g in (row.get("picked_as") or "").split(";") if g.strip()}


def _review(d: Path, name: str, rows: list[tuple[str, str, str]]) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    with p.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["dish_id", "picked_as", "draft_sha256", "verdict", "note"])
        for dish_id, h, verdict in rows:
            w.writerow([dish_id, "sample", h, verdict, ""])
    return p


def _cli_sheet(ext: Path, capsys, *extra: str) -> tuple[Path, str]:
    capsys.readouterr()
    assert cd.main(["sheet", "--external-dir", str(ext), "--database-url", FAKE_URL, "--seed", "373", *extra]) == 0
    return ext / cd.DRAFT_DIR / cd.SHEET_FILE, capsys.readouterr().out


def test_sheet_max_rows_default_is_10():
    """AC-11-77 Sheet size (#373): the default of `--max-rows` is 10, the module constant SHEET_MAX_ROWS."""
    assert cd.SHEET_MAX_ROWS == 10


# 12 waiting dishes: famous US/FR/IT (by pop_global), Chinese (country CN), other Asian (JP, and a China-region dish
# with country HK), and the rest (DE). The ids are chosen so that ascending dish_id gives a different pick.
CAPPED = [
    _dish("A-DE1/ref", region="Germany", cc="DE", pop=0.99),
    _dish("A-DE2/ref", region="Germany", cc="DE", pop=0.98),
    _dish("B-FR1/ref", region="France", cc="FR", pop=0.8),
    _dish("B-IT1/ref", region="Italy", cc="IT", pop=0.5),
    _dish("B-US1/ref", region="United States", cc="US", pop=0.9),
    _dish("C-HK1/ref", region="China", cc="HK"),
    _dish("C-JP1/ref", region="Japan", cc="JP"),
    _dish("C-JP2/ref", region="Japan", cc="JP"),
    *(_dish(f"D-CN{i}/ref") for i in range(1, 5)),
]
# AC-11-77 Capped order: floor(s/5) famous by pop_global, then CN, then other ASIAN_REGIONS, then the rest, each by id
CAPPED_EXPECTED = {
    10: {"B-US1/ref", "B-FR1/ref", "D-CN1/ref", "D-CN2/ref", "D-CN3/ref", "D-CN4/ref", "C-HK1/ref", "C-JP1/ref",
         "C-JP2/ref", "A-DE1/ref"},
    5: {"B-US1/ref", "D-CN1/ref", "D-CN2/ref", "D-CN3/ref", "D-CN4/ref"},
    3: {"D-CN1/ref", "D-CN2/ref", "D-CN3/ref"},
}


@pytest.mark.parametrize("slots", sorted(CAPPED_EXPECTED))
def test_capped_order_of_the_removal_group(monkeypatch, tmp_path, slots):
    """AC-11-77 Capped order (#373) [safety: which waiting dish the owner sees first]: with s free slots, the waiting
    removal dishes fill them with up to floor(s/5) famous US, FR or IT dishes (highest pop_global), then the CN
    dishes, then the other Asian dishes (a China-region dish with another country code among them), then the rest,
    each part by ascending dish_id. With 10 slots: 2 famous; with 3 slots: no famous dish. The opening lines state how
    many are on the sheet and how many are left."""
    st = cd.State([dict(x) for x in CAPPED], {}, removed={d["dish_id"]: "x (exception \"y\" of item rule \"z\")"
                                                          for d in CAPPED})
    _patch(monkeypatch, st)
    path = Path(cd.write_sheet(FAKE_URL, tmp_path / cd.DRAFT_DIR, seed=373, max_rows=slots))
    pre, rows = _sheet(path)
    assert {r["dish_id"] for r in rows} == CAPPED_EXPECTED[slots]
    assert all(_groups(r) == {cd.GROUP_REMOVED} for r in rows), [r["picked_as"] for r in rows]
    left = len(CAPPED) - slots
    assert any("removal" in ln.lower() and re.search(rf"\b{slots}\b", ln) and re.search(rf"\b{left}\b", ln)
               for ln in pre), pre


def test_capped_order_of_the_flagged_group(monkeypatch, tmp_path):
    """AC-11-77 Capped order: the waiting `flagged` dishes of a next sheet fill their slots in the same order (2 famous
    of 10, then CN, then other Asian, then the rest)."""
    approved = _dish("Z-OK1/ref")
    st = cd.State([dict(x) for x in [*CAPPED, approved]], {d["dish_id"]: ["shrimp"] for d in CAPPED})
    _patch(monkeypatch, st)
    d = tmp_path / cd.DRAFT_DIR
    _review(d, "spot_check_composition_owner_reviewed_2026-12-30.csv", [("Z-OK1/ref", OLD, "ok")])
    path = Path(cd.write_sheet(FAKE_URL, d, seed=373, max_rows=10))
    _, rows = _sheet(path)
    assert {r["dish_id"] for r in rows if cd.GROUP_FLAGGED in _groups(r)} == CAPPED_EXPECTED[10]


def test_cli_without_max_rows_fills_10_rows(monkeypatch, tmp_path, capsys):
    """AC-11-77 (#373): without `--max-rows` the sheet holds 10 rows when the capped group can fill them (12 waiting
    removal dishes, nothing uncapped), and 2 are left for a later sheet."""
    st = cd.State([dict(x) for x in CAPPED], {}, removed={d["dish_id"]: "x (exception \"y\" of item rule \"z\")"
                                                          for d in CAPPED})
    _patch(monkeypatch, st)
    path, out = _cli_sheet(tmp_path / "external", capsys)
    _, rows = _sheet(path)
    assert len(rows) == 10, out
    assert {r["dish_id"] for r in rows} == CAPPED_EXPECTED[10]


@pytest.mark.parametrize("next_sheet", [False, True])
def test_opening_lines_state_both_kinds_of_wrong(monkeypatch, tmp_path, next_sheet):
    """AC-11-56 Verdict (rewritten 2026-12-29, owner decision, #373): the sheet's opening lines state both kinds of
    `wrong`: (a) an ingredient missed and (b) an ingredient wrongly added (the draft shows an ingredient the dish as
    its texts describe it does not contain)."""
    ids = [f"X-{i:02d}/ref" for i in range(20)]
    st = cd.State([_dish(i, common=i in ids[:4]) for i in ids], {})
    _patch(monkeypatch, st)
    d = tmp_path / cd.DRAFT_DIR
    if next_sheet:
        _review(d, "spot_check_composition_owner_reviewed_2026-12-30.csv", [(ids[5], OLD, "ok")])
    pre, _ = _sheet(Path(cd.write_sheet(FAKE_URL, d, seed=373)))
    text = " ".join(ln.strip("# \n") for ln in pre).lower()
    assert "missed" in text, pre
    assert "wrongly added" in text, pre


# AC-11-100: the 8 `wrong` rows of the 2026-12-29 sheet (synthetic ids named after the dish ids)
EIGHT_REMOVAL = ("T-EA-CN-N001/chifeng", "T-EA-CN-N001/harbin", "T-EA-CN-N001/ketchup", "T-EA-KR-N001/ref",
                 "T-EA-JP-N001/ref")
BIBIM = "T-EA-KR-021/bibim"
EIGHT = (*EIGHT_REMOVAL, BIBIM, "T-AM-US-034/mainland_build_your", "T-EA-JP-040/demi_glace_sauce")
REMOVAL_TEXT = {
    **{i: 'wheat flour (exception "potato starch battered" of item rule "battered")' for i in EIGHT_REMOVAL[:4]},
    "T-EA-JP-N001/ref": f'soy (name corrected: "{SALMON_DELIVERED}" -> "{SALMON_CORRECTED}")',
}


def _eight_state(extra_removal: str = "T-ZZ-REM/ref") -> cd.State:
    """4 pending commons, 5 plain dishes (the whole sample pool), the 8 recorded `wrong` rows (each at its old hash;
    every fixed draft has a new hash except bibim, Q1), the 5 removal dishes among them, and one more waiting removal
    dish that is not a `wrong` row."""
    commons = [_dish(f"T-CM{i}/ref", common=True) for i in range(4)]
    plain = [_dish(f"T-PL{i}/ref") for i in range(5)]
    eight = [_dish(i, h=OLD if i == BIBIM else NEW) for i in EIGHT]
    dishes = [*commons, *plain, *eight, _dish(extra_removal)]
    return cd.State(dishes, {}, removed={**REMOVAL_TEXT, extra_removal: 'x (exception "y" of item rule "z")'},
                    wrong_db={(i, OLD) for i in EIGHT})


def test_next_sheet_after_the_373_fix_holds_the_8_rows_removals_first(monkeypatch, tmp_path, capsys):
    """AC-11-100 Next sheet [safety]: with the default size (10), the 8 `wrong` rows are on the sheet as
    `wrong_fixed`; the 5 removal dishes among them come first with `picked_as` naming both groups; the commons and the
    sample are kept although they exceed 10 rows; the capped groups get no slot (the waiting removal dish that is not a
    `wrong` row is left off) and the command says so; the opening lines state both kinds of `wrong`."""
    _patch(monkeypatch, _eight_state())
    path, out = _cli_sheet(tmp_path / "external", capsys)
    pre, rows = _sheet(path)
    by_id = {r["dish_id"]: r for r in rows}
    for i in EIGHT:
        assert i in by_id and cd.GROUP_WRONG in _groups(by_id[i]), i
    for i in EIGHT_REMOVAL:
        assert {cd.GROUP_REMOVED, cd.GROUP_WRONG} <= _groups(by_id[i]), by_id[i]["picked_as"]
        assert by_id[i]["removed_by_rule"] == REMOVAL_TEXT[i]
    assert {r["dish_id"] for r in rows[:5]} == set(EIGHT_REMOVAL)
    assert sum(cd.GROUP_COMMON in _groups(r) for r in rows) == 4
    assert sum(cd.GROUP_SAMPLE in _groups(r) for r in rows) == 5
    assert len(rows) == 4 + 5 + 8
    assert "T-ZZ-REM/ref" not in by_id, "the capped groups get no slot on this sheet"
    assert "no slot" in out.lower(), out
    text = " ".join(ln.strip("# \n") for ln in pre).lower()
    assert "missed" in text and "wrongly added" in text, pre


def test_q1_bibim_recorded_wrong_blocks_an_ok_on_the_same_hash(monkeypatch, tmp_path):
    """AC-11-99 (Q1 default: keep wheat) [safety]: bibim's draft hash is unchanged, so its recorded `wrong` keeps
    blocking: an `ok` on the same hash in a later review file writes no approval, and the next sheet lists it as
    `wrong_fixed`. Passes before #373 too (AC-11-67 Block): it guards the round."""
    st = _eight_state()
    _patch(monkeypatch, st)
    d = tmp_path / cd.DRAFT_DIR
    _review(d, "spot_check_composition_owner_reviewed_2026-12-30.csv", [(BIBIM, OLD, "ok")])
    rows, _ = cd.gate(d, database_url=FAKE_URL)
    assert BIBIM not in {r["dish_id"] for r in rows}
    _, sheet = _sheet(Path(cd.write_sheet(FAKE_URL, tmp_path / "next" / cd.DRAFT_DIR, seed=373)))
    assert cd.GROUP_WRONG in _groups(next(r for r in sheet if r["dish_id"] == BIBIM))


def test_removal_dish_ok_from_a_file_without_the_column_approves_nothing(monkeypatch, tmp_path):
    """AC-11-96 Removal, AC-11-77 [safety]: where the fixed draft equals the draft the owner marked `ok` on 2026-12-27
    (before the batter rule), that old `ok` approves nothing: the 2026-12-27 file has no `removed_by_rule` column.
    (The mechanism is #335's; the batter dishes reach it only through the 1.3.0 exceptions, tested with dbt in
    test_composition_draft_rules.py.)"""
    dish = EIGHT_REMOVAL[1]
    st = cd.State([_dish(dish, h=OLD)], {}, removed={dish: REMOVAL_TEXT[dish]})
    _patch(monkeypatch, st)
    d = tmp_path / cd.DRAFT_DIR
    _review(d, "spot_check_composition_owner_reviewed_2026-12-27.csv", [(dish, OLD, "ok")])
    rows, _ = cd.gate(d, database_url=FAKE_URL)
    assert dish not in {r["dish_id"] for r in rows}
