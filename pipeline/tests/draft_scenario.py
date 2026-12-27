"""#264: the synthetic relabel delivery shared by the draft-composition tests (AC-11-55, AC-11-56).

Invented data only (T-* ids). The committed relabel fixture (fixtures/relabel/full_v24/) is copied outside the repo
by `make_relabel_delivery` and edited here so that it holds more than 100 `relabel_pending` dishes:

- the fixture's own pending rows: `T-7/egg` (made the delivered common version of T-7, so T-7 has a pending common;
  its version_note loses "soy-", so no common is flagged by the label-composition check),
  `T-N1/ref` (draft names shrimp paste: draft shellfish `not_compatible`, hidden form of shellfish; label "with crab")
  and `T-N2/ref` (draft names fish sauce and sesame seeds; label "with prawns"), both label-check hits;
- three more pending commons of catalog concepts: `T-2/alt`, `T-9/alt`, `T-12/alt` (their `/ref` rows are no longer
  the delivered common), so there are 4 pending commons, like AM-US-024, SA-IN-014, SEU-IB-001 and SEU-IT-016 live;
- two label-check hits: `T-L1/shrimp` (label "with shrimp", draft has no shrimp) and `T-L2/ref` (its version_note
  names peanut, the draft has none: the version_note part of the check, AC-11-56);
- `T-S1/ref`: a draft with no body item (`is_structure_known = false`: never switches);
- `T-C1/ref`: region `Levant`, which is not a country, so it has no country code (the gate never approves it);
- 124 plain dishes `T-P001/ref` ... `T-P124/ref` over five regions (China 60, Japan 35,
  "Malaysia, Singapore, Indonesia" 20, United States 5, Italy 4) for the sample weighting; `T-P005/ref` names
  oyster sauce (a shellfish hidden form).
134 relabel_pending dishes in all.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
from pathlib import Path

TEMPLATE = "T-N1/ref"
RULES = ("vegetarian", "vegan", "gluten_free", "dairy_free", "peanut_free", "tree_nut_free", "sesame_free",
         "fish_free", "pork_free", "halal", "shellfish_free", "egg_free", "soy_free")
PERMISSIVE = ("compatible", "omit_on_request", "variant_only")
PENDING_NOTE = "Composition not reviewed yet: ask about every allergen."

PENDING_COMMONS = ("T-7/egg", "T-2/alt", "T-9/alt", "T-12/alt")
OLD_COMMON_REFS = {"T-7/egg": "T-7/ref", "T-2/alt": "T-2/ref", "T-9/alt": "T-9/ref", "T-12/alt": "T-12/ref"}
LABEL_HIT = "T-L1/shrimp"  # variant_label names shrimp, draft lacks it
NOTE_HIT = "T-L2/ref"  # version_note names peanut, draft lacks it
NO_BODY = "T-S1/ref"
NO_COUNTRY = "T-C1/ref"
SHRIMP_PASTE = "T-N1/ref"
FISH_SAUCE = "T-N2/ref"
OYSTER_SAUCE = "T-P005/ref"
PLAIN = "T-P010/ref"
BULK_REGIONS = (
    ("China", 60), ("Japan", 35), ("Malaysia, Singapore, Indonesia", 20), ("United States", 5), ("Italy", 4),
)
ITALIAN = ("T-P121/ref", "T-P122/ref", "T-P123/ref", "T-P124/ref")  # the Italy rows of BULK (no country in the fixture)


def _item(ingredient: str, prominence: float = 0.6, drives: list[str] | None = None, optional: bool = False) -> dict:
    out: dict = {"ingredient": ingredient, "prominence": prominence, "drives": drives or ["umami"]}
    if optional:
        out["optional"] = True
    return out


def _grammar(base: list[dict], body: list[dict], accent: list[dict] | None = None) -> str:
    return json.dumps({"base": base, "body": body, "accent": accent or []})


def _bulk() -> list[tuple[str, str]]:
    out, n = [], 0
    for region, count in BULK_REGIONS:
        for _ in range(count):
            n += 1
            out.append((f"T-P{n:03d}/ref", region))
    return out


BULK = _bulk()

# dish_id -> (concept, region, subregion, variant_label, version_note, is_common_version, grammar)
NEW_ROWS: dict[str, tuple[str, str, str, str, str, str, str]] = {
    "T-2/alt": ("T-2", "China", "Hong Kong", "street cart", "Invented pending common of T-2.", "True",
                _grammar([_item("curry sauce")], [_item("fish balls", 0.8, ["richness"])])),
    "T-9/alt": ("T-9", "China", "", "with noodles", "Invented pending common of T-9.", "True",
                _grammar([_item("chili oil")], [_item("chicken and hand-pulled noodles", 0.8, ["richness"])])),
    "T-12/alt": ("T-12", "Malaysia, Singapore, Indonesia", "", "with rice", "Invented pending common of T-12.", "True",
                 _grammar([_item("tamarind broth")], [_item("beef and rice", 0.8, ["richness"])])),
    LABEL_HIT: ("T-L1", "China", "", "with shrimp", "Invented fixture row: a noodle soup.", "True",
                _grammar([_item("clear broth")], [_item("wheat noodles", 0.8, ["richness"])])),
    NOTE_HIT: ("T-L2", "Japan", "", "", "Served with a peanut dip on the side.", "True",
               _grammar([_item("light broth")], [_item("rice cakes", 0.8, ["richness"])])),
    NO_BODY: ("T-S1", "China", "", "", "Invented fixture row with no main component.", "True",
              _grammar([_item("stock")], [])),
    NO_COUNTRY: ("T-C1", "Levant", "", "", "Invented fixture row with no country.", "True",
                 _grammar([_item("olive oil")], [_item("lentils and rice", 0.8, ["richness"])])),
}
for _i, (_id, _region) in enumerate(BULK, start=1):
    _base = [_item("oyster sauce")] if _id == OYSTER_SAUCE else [_item("garlic and ginger")]
    NEW_ROWS[_id] = (_id.split("/")[0], _region, "", "", f"Invented bulk fixture row {_i}.", "True",
                     _grammar(_base, [_item(f"steamed vegetables {_i}", 0.8, ["richness"])]))

GRAMMAR_EDITS = {
    SHRIMP_PASTE: _grammar([_item("seasoning base"), _item("shrimp paste")],
                           [_item("rice porridge with crickets", 0.8, ["richness"])]),
    FISH_SAUCE: _grammar([_item("seasoning base"), _item("fish sauce")],
                         [_item("steamed rice sheet roll", 0.8, ["richness"])], [_item("sesame seeds", 0.2)]),
}


def edit_dishes(header, rows):
    by_id = {r["dish_id"]: r for r in rows}
    template = by_id[TEMPLATE]
    for dish_id, grammar in GRAMMAR_EDITS.items():
        by_id[dish_id]["flavour_grammar"] = grammar
    # label-check hits too (their drafts name no crab or prawn): flagged, so never on sheet 1 and never switched
    # (AC-11-56, rewritten 2026-12-27)
    by_id[SHRIMP_PASTE]["variant_label"] = "with crab"
    by_id[FISH_SAUCE]["variant_label"] = "with prawns"
    # 4 pending commons: the delivered common of T-7, T-2, T-9 and T-12 is a pending row
    by_id["T-7/egg"]["is_common_version"] = "True"
    # the fixture note says "soy-braised egg" and the draft has no soy, which would make T-7/egg a flagged common
    # (AC-11-56, rewritten 2026-12-27); the scenario keeps the 4 commons unflagged so that all 4 switch, and
    # test_a_flagged_common_is_on_sheet_1_but_never_switches flags a common on purpose
    by_id["T-7/egg"]["version_note"] = "The same braise served with a braised egg as the main item."
    for ref in ("T-7/ref", "T-2/ref", "T-9/ref", "T-12/ref"):
        by_id[ref]["is_common_version"] = "False"
    for dish_id, (concept, region, sub, label, note, common, grammar) in NEW_ROWS.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=concept, canonical_name=f"Fixture dish {dish_id}", region=region,
                 subregion=sub, variant_label=label, version_note=note, is_common_version=common,
                 flavour_grammar=grammar, rubric_version="v2.4")
        rows.append(r)
    return header, rows


def edit_sources(header, rows):
    template = next(r for r in rows if r["dish_id"] == TEMPLATE)
    for dish_id in NEW_ROWS:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


def delivered_grammar(dish_id: str) -> dict:
    """The relabel grammar this scenario delivers for a dish (the expected draft grammar)."""
    from conftest import RELABEL_DISHES, RELABEL_FIXTURE

    if dish_id in GRAMMAR_EDITS:
        return json.loads(GRAMMAR_EDITS[dish_id])
    if dish_id in NEW_ROWS:
        return json.loads(NEW_ROWS[dish_id][6])
    with (RELABEL_FIXTURE / RELABEL_DISHES).open(newline="", encoding="utf-8") as f:
        return json.loads(next(r for r in csv.DictReader(f) if r["dish_id"] == dish_id)["flavour_grammar"])


def expected_ingredient_rows(dish_id: str) -> set[tuple]:
    """(dish_id, tier, position, ingredient, is_optional) per grammar item, written out from dish_ingredients'
    contract: tiers base, body, accent; positions from 1; only an explicit `"optional": true` is optional."""
    g = delivered_grammar(dish_id)
    out = set()
    for tier in ("base", "body", "accent"):
        for pos, item in enumerate(g.get(tier) or [], start=1):
            out.add((dish_id, tier, pos, item["ingredient"], item.get("optional") is True))
    return out


# ------------------------------------------------------------------------------------------------ sheet helpers


def split_sheet(path: Path) -> tuple[list[str], list[str], list[dict[str, str]]]:
    """(preamble lines before the header, header, rows). The header is the first line starting with `dish_id,`."""
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    idx = next((i for i, ln in enumerate(lines) if ln.startswith("dish_id,")), None)
    assert idx is not None, f"{path}: no header line starting with dish_id"
    reader = csv.DictReader(io.StringIO("".join(lines[idx:])))
    rows = list(reader)
    return lines[:idx], list(reader.fieldnames or []), rows


def write_marked(path: Path, verdicts: dict[str, str] | None = None, default: str = "ok",
                 edit=None) -> None:
    """Mark every row `default` (or the verdict given per dish id), keep the preamble lines, and apply `edit(rows)`."""
    pre, header, rows = split_sheet(path)
    for r in rows:
        r["verdict"] = (verdicts or {}).get(r["dish_id"], default)
    if edit is not None:
        edit(rows)
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=header, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    path.write_text("".join(pre) + buf.getvalue(), encoding="utf-8")


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()
