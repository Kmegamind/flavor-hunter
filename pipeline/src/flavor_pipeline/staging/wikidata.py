"""Wikidata dish items -> staging: one row per item (QID), a long alias table, and the dropped non-dishes.

Same cleaning and course-group rules as analysis/wikidata_overlap/match_wd.py
(see docs/research/2026-12-17-wikidata-overlap.md §1).
"""

import json
from collections import Counter, defaultdict
from collections.abc import Callable
from pathlib import Path
from typing import Any

from flavor_pipeline import countries
from flavor_pipeline.fetch.wikidata import CATEGORIES, QUERIES
from flavor_pipeline.normalize import key, norm
from flavor_pipeline.quality import Duplicate, Step, find_duplicates

SOURCE = "wikidata"

# Items whose direct class says "not a real dish for us".
NOISE_CLASSES: dict[str, str] = {
    "Q16323605": "food brand", "Q167270": "trademark", "Q431289": "brand", "Q2424752": "product",
    "Q127658477": "Papa Louie special recipe (video game)", "Q15731648": "fictional food",
    "Q10855061": "archaeological find", "Q951964": "food product", "Q25403900": "food ingredient",
    "Q1778821": "cuisine", "Q2625877": "type of pasta (shape)", "Q1361086": "chocolate bar",
    "Q11312555": "candy bar", "Q16980826": "Jolly Rancher flavour",
}
# First group whose categories match wins.
GROUPS: list[tuple[str, list[str]]] = [
    ("sweet", ["dessert", "confectionery", "cake", "cookie", "candy", "sweet_dish", "ice_cream", "pudding"]),
    ("drink_sauce", ["drink", "sauce", "condiment"]),
    ("main_like", ["main_course", "meat_dish", "fish_dish", "seafood_dish", "chicken_dish", "pork_dish",
                   "beef_dish", "lamb_dish", "rice_dish", "noodle_dish", "pasta_dish", "soup", "stew", "curry",
                   "pizza", "kebab"]),
    ("maybe_main", ["egg_dish", "vegetable_dish", "potato_dish", "dumpling", "sandwich", "porridge", "pasta"]),
    ("bread_pastry", ["bread", "pastry", "baked_good"]),
    ("side_snack", ["snack", "appetizer", "side_dish", "salad", "street_food"]),
]
UNCLASSIFIED = "unclassified"
assert {c for _, cs in GROUPS for c in cs} == set(CATEGORIES), "GROUPS must cover every fetched category"

COLUMNS = ["qid", "source", "label", "name_norm", "name_key", "sitelinks", "enwiki", "well_known",
           "aliases", "alias_count", "countries_raw", "country_codes", "country_names",
           "country_region_hints", "countries_unmapped", "cuisines", "materials", "categories",
           "course_group"]
ALIAS_COLUMNS = ["qid", "source", "alias", "alias_norm", "alias_key"]
DROPPED_COLUMNS = ["qid", "source", "label", "reasons"]

Loader = Callable[[str], list[dict[str, str]]]


def folder_loader(folder: Path) -> Loader:
    """Read <folder>/<query>.json; a missing file reads as an empty list (reported as missing)."""
    def load(name: str) -> list[dict[str, str]]:
        p = folder / f"{name}.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else []
    return load


def course_group(cats: set[str]) -> str:
    for g, names in GROUPS:
        if cats & set(names):
            return g
    return UNCLASSIFIED


def _group(rows: list[dict[str, str]], field: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = defaultdict(list)
    for r in rows:
        if r.get(field):
            out[r["item"]].append(r[field])
    return out


def _int(v: Any) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def stage(load: Loader) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]],
                                 list[Step | Duplicate]]:
    """Returns (item rows, alias rows, dropped non-dish rows, quality items)."""
    data = {n: load(n) for n in QUERIES}
    load = data.__getitem__
    missing = [n for n, rows in data.items() if not rows]
    label_rows = load("labels")
    lab: dict[str, dict[str, Any]] = {}
    for r in label_rows:
        if not r.get("item") or not r.get("label"):
            continue
        d = lab.setdefault(r["item"], {"label": r["label"], "sitelinks": 0, "enwiki": None})
        d["sitelinks"] = max(_int(r.get("sitelinks")), d["sitelinks"])
        if r.get("enwiki"):
            d["enwiki"] = r["enwiki"]
    classes_rows = load("direct_classes")
    dish_set = {r["item"] for r in classes_rows if r.get("item")}

    alts = _group(load("altlabels"), "alt")
    country_rows, cuisine_rows = load("country"), load("cuisine")
    ctry, cuis, cuis_c = (_group(country_rows, "countryLabel"), _group(cuisine_rows, "cuisineLabel"),
                          _group(cuisine_rows, "cuisineCountryLabel"))
    mats, classes = _group(load("materials"), "matLabel"), _group(classes_rows, "cls")
    cats: dict[str, set[str]] = defaultdict(set)
    for n in CATEGORIES:
        for r in load(f"cat_{n}"):
            if r.get("item") in lab:  # category queries are not limited to dishes: intersect here
                cats[r["item"]].add(n)

    items: list[dict[str, Any]] = []
    alias_rows: list[dict[str, Any]] = []
    dropped_rows: list[dict[str, Any]] = []
    noise_reasons: Counter[str] = Counter()
    for q, d in lab.items():
        noise = sorted({NOISE_CLASSES[c] for c in classes.get(q, []) if c in NOISE_CLASSES})
        if noise:
            noise_reasons.update(noise)
            dropped_rows.append({"qid": q, "source": SOURCE, "label": d["label"], "reasons": noise})
            continue
        raw_c = sorted(set(ctry.get(q, [])) | set(cuis_c.get(q, [])))
        codes: set[str] = set()
        hints: set[str] = set()
        unmapped: list[str] = []
        for c in raw_c:
            kind, iso, h = countries.classify(c)
            if iso:
                codes.add(iso)
            elif kind == "region":
                hints |= h
            elif kind == "unmapped":
                unmapped.append(c)
        aliases = sorted(set(alts.get(q, [])))
        codes_sorted = sorted(codes)
        items.append({
            "qid": q, "source": SOURCE, "label": d["label"], "name_norm": norm(d["label"]),
            "name_key": key(d["label"]), "sitelinks": d["sitelinks"], "enwiki": d["enwiki"],
            "well_known": d["sitelinks"] >= 3 or bool(d["enwiki"]),
            "aliases": aliases, "alias_count": len(aliases), "countries_raw": raw_c,
            "country_codes": codes_sorted, "country_names": [countries.display_name(c) for c in codes_sorted],
            "country_region_hints": sorted(hints), "countries_unmapped": unmapped,
            "cuisines": sorted(set(cuis.get(q, []))), "materials": sorted(set(mats.get(q, []))),
            "categories": sorted(cats.get(q, set())), "course_group": course_group(cats.get(q, set())),
        })
        for a in aliases:
            alias_rows.append({"qid": q, "source": SOURCE, "alias": a, "alias_norm": norm(a),
                               "alias_key": key(a)})

    n_collapsed = len(label_rows) - len(lab)
    s_items = Step(SOURCE, "labelled_items", len(label_rows), len(lab), notes={
        "label_rows_collapsed_to_one_item": n_collapsed,
        "dish_set_items_incl_unlabelled": len(dish_set),
        "dish_set_items_without_english_label": len(dish_set - set(lab)),
        "missing_query_files": missing,
        "note": "several label rows per item when it has several enwiki links; collapsed, not dropped",
    })
    s_noise = Step(SOURCE, "drop_non_dishes", len(lab), len(items),
                   dropped=_first_reason_counts(dropped_rows),
                   notes={"items_per_noise_class_(an_item_can_have_several)": dict(noise_reasons.most_common())})
    unm = Counter(c for it in items for c in it["countries_unmapped"])
    s_ctry = Step(SOURCE, "country_codes", len(items), len(items), notes={
        "items_with_country_code": sum(1 for it in items if it["country_codes"]),
        "items_with_region_hint_only": sum(1 for it in items if not it["country_codes"]
                                           and it["country_region_hints"]),
        "items_without_any_country": sum(1 for it in items if not it["countries_raw"]),
        "items_with_unmapped_label": sum(1 for it in items if it["countries_unmapped"]),
        "distinct_unmapped_labels": len(unm),
        "top_unmapped_labels": dict(unm.most_common(25)),
    })
    s_course = Step(SOURCE, "course_group", len(items), len(items), notes={
        "course_group": dict(Counter(it["course_group"] for it in items).most_common()),
        "well_known": sum(1 for it in items if it["well_known"]),
    })
    s_alias = Step(SOURCE, "aliases", len(items), len(alias_rows), notes={
        "items_with_alias": sum(1 for it in items if it["alias_count"]),
        "note": "rows_out = alias rows (one per alias), not items",
    })
    dups = [find_duplicates([it["name_key"] for it in items], source=SOURCE, kind="same label key",
                            action="kept; matcher tie-break prefers same country, more sitelinks",
                            labels=[f"{it['label']} ({it['qid']})" for it in items])]
    return items, alias_rows, dropped_rows, [s_items, s_noise, s_ctry, s_course, s_alias, *dups]


def _first_reason_counts(dropped_rows: list[dict[str, Any]]) -> dict[str, int]:
    """One reason per dropped item (its first, alphabetically) so the counts add up to rows dropped."""
    return dict(Counter(r["reasons"][0] for r in dropped_rows).most_common())
