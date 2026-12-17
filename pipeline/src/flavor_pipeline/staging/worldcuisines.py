"""WorldCuisines food-kb -> staging: one row per WC dish, plus a long alias table.

`text_description` is not carried into staging: it is Wikipedia-derived text under an unclear licence,
and the decision (docs/decisions.md) is to use WC only as matching keys and review flags.
"""

import ast
import json
from collections import Counter
from pathlib import Path
from typing import Any

from flavor_pipeline import countries
from flavor_pipeline.normalize import key, norm
from flavor_pipeline.quality import Duplicate, Step, find_duplicates

SOURCE = "worldcuisines"

# Course guess from coarse_categories (same sets as analysis/worldcuisines_overlap/match.py).
MAIN_LIKE = frozenset({"meat", "stew", "noodle", "soup", "rice", "fish", "seafood", "pasta", "curry", "egg",
                       "beans", "dumpling", "tofu", "chicken", "stir fry", "porridge", "casserole", "pizza",
                       "hot pot", "lamb", "mutton", "cutlet", "skewer", "sandwich", "meatball", "platter",
                       "sausage", "omelette", "lentil", "stuffed food", "wrap", "dim sum"})
SWEET_LIKE = frozenset({"dessert", "cake", "sweets", "cookies", "biscuit", "pudding", "confectionery", "candy",
                        "doughnut", "jelly", "sugar", "sweet paste", "sweetener"})

# Alias placeholders: these keys never hold a real alias; these values mean "language unknown / none".
PLACEHOLDER_KEYS = frozenset({"no_alias", "name", "not_stated"})
PLACEHOLDER_LANGS = frozenset({"not_stated", "no_alias", ""})
# The real format is one {alias: language} pair per dict. Some rows instead hold generated junk records such as
# {'name': 'John', 'age': 30, 'city': 'New York'} or {'section': 'not_stated'}. Those keys are field names, not
# dish names (found by profiling the 2,414 rows on 2026-12-17), so they are dropped and counted.
JUNK_KEYS = frozenset({
    "section", "section_name", "alias", "group", "group_name", "host", "hosts", "hosts_list", "ip", "port",
    "label", "value", "word", "term", "translation", "language", "age", "city", "year", "event", "address",
    "price", "quantity", "id", "custom", "roles", "meaning", "command", "phrase", "alternative_name",
    "team_id", "team_descr", "pinyin", "john", "jane", "doe", "mike", "john doe", "jane doe", "jane smith",
    "english", "french",
})

COLUMNS = ["row_idx", "source", "name", "name_norm", "name_key", "aliases", "alias_count",
           "countries_raw", "country_codes", "country_names", "country_region_hints", "is_global",
           "countries_unmapped", "area", "region1", "regions", "coarse_categories", "fine_categories",
           "cuisines", "associated_cuisines", "course_guess"]
ALIAS_COLUMNS = ["row_idx", "source", "alias", "language", "alias_norm", "alias_key"]


def load_json(path: Path) -> list[dict[str, Any]]:
    return json.loads(path.read_text(encoding="utf-8"))


def course_guess(coarse: list[str] | None) -> str:
    """'sweet' if any sweet category, else 'main_like' if any main-like category, else 'other'."""
    s = set(coarse or [])
    if s & SWEET_LIKE:
        return "sweet"
    if s & MAIN_LIKE:
        return "main_like"
    return "other"  # bread, pastry, snack, side dish, salad, condiment, ...


def _literal(s: str) -> tuple[Any, bool]:
    """Parse a Python-literal string safely (never eval). Falls back to JSON for 'true'/'null' forms."""
    try:
        return ast.literal_eval(s), True
    except (ValueError, SyntaxError, MemoryError, RecursionError):
        pass
    try:
        return json.loads(s), True
    except (json.JSONDecodeError, TypeError):
        return None, False


def parse_alias(raw: Any) -> tuple[list[dict[str, str | None]], str, int]:
    """WC `alias` -> ([{alias, language}], status, junk entries dropped).

    status: 'ok' (>= 1 alias), 'none' (empty or only placeholders/junk), 'unparseable'.
    Dropped: placeholder keys (no_alias / name / not_stated; the 'name' key holds made-up values such as
    'John Doe'), entries whose value is 'no_alias', record-shaped dicts with more than one key, and JUNK_KEYS.
    Language 'not_stated' / '' / lists / bools -> None. Repeated aliases are kept once.
    """
    if raw is None or (isinstance(raw, str) and raw.strip() in ("", "nan")):
        return [], "none", 0
    if isinstance(raw, str):
        val, ok = _literal(raw)
        if not ok:
            return [], "unparseable", 0
    else:
        val = raw
    if isinstance(val, dict):
        val = [val]
    if not isinstance(val, (list, tuple)):
        return [], "none", 0
    out: list[dict[str, str | None]] = []
    seen: set[str] = set()
    junk = 0
    for d in val:
        if not isinstance(d, dict):
            continue
        if len(d) > 1:  # a record such as {'name': ..., 'age': ...}, not an {alias: language} pair
            junk += 1
            continue
        for k, v in d.items():
            if not isinstance(k, str) or not k.strip():
                continue
            name = k.strip()
            if name.casefold() in PLACEHOLDER_KEYS or name.strip("[]").casefold() == "no_alias":
                continue
            if v == "no_alias":
                continue
            if name.casefold() in JUNK_KEYS:
                junk += 1
                continue
            lang = v.strip() if isinstance(v, str) and v.strip() not in PLACEHOLDER_LANGS else None
            if name not in seen:
                seen.add(name)
                out.append({"alias": name, "language": lang})
    return out, ("ok" if out else "none"), junk


def _list(v: Any) -> list[str]:
    if isinstance(v, list):
        return [str(x).strip() for x in v if x is not None and str(x).strip() and str(x).strip() != "nan"]
    return []


def _region(v: Any) -> str | None:
    if not isinstance(v, str) or v.strip() in ("", "nan"):
        return None
    return v.strip()


def map_countries(names: list[str]) -> dict[str, Any]:
    codes: set[str] = set()
    hints: set[str] = set()
    unmapped: list[str] = []
    is_global = False
    for n in names:
        kind, iso, h = countries.classify(n)
        if kind == "country" and iso:
            codes.add(iso)
        elif kind == "region":
            hints |= h
        elif kind == "global":
            is_global = True
        elif kind == "unmapped":
            unmapped.append(n)
    codes_sorted = sorted(codes)
    return {"country_codes": codes_sorted, "country_names": [countries.display_name(c) for c in codes_sorted],
            "country_region_hints": sorted(hints), "is_global": is_global, "countries_unmapped": unmapped}


def stage(raw: list[dict[str, Any]]
          ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[Step | Duplicate]]:
    """Returns (dish rows, alias rows, quality items)."""
    rows: list[dict[str, Any]] = []
    alias_rows: list[dict[str, Any]] = []
    dropped: Counter[str] = Counter()
    alias_status: Counter[str] = Counter()
    junk_total = 0
    seen_idx: set[Any] = set()
    for r in raw:
        name = (r.get("name") or "").strip()
        if not name:
            dropped["missing:name"] += 1
            continue
        if r.get("row_idx") in seen_idx:
            dropped["duplicate:row_idx"] += 1
            continue
        seen_idx.add(r.get("row_idx"))
        aliases, st, junk = parse_alias(r.get("alias"))
        alias_status[st] += 1
        junk_total += junk
        ctry = _list(r.get("countries"))
        coarse = _list(r.get("coarse_categories"))
        row = {
            "row_idx": r.get("row_idx"), "source": SOURCE, "name": name, "name_norm": norm(name),
            "name_key": key(name), "aliases": [a["alias"] for a in aliases], "alias_count": len(aliases),
            "countries_raw": ctry, **map_countries(ctry), "area": _list(r.get("area")),
            "region1": _region(r.get("region1")),
            "regions": [x for x in (_region(r.get(f"region{i}")) for i in range(1, 6)) if x],
            "coarse_categories": coarse, "fine_categories": _list(r.get("fine_categories")),
            "cuisines": _list(r.get("cuisines")), "associated_cuisines": _list(r.get("associated_cuisines")),
            "course_guess": course_guess(coarse),
        }
        rows.append(row)
        for a in aliases:
            alias_rows.append({"row_idx": row["row_idx"], "source": SOURCE, "alias": a["alias"],
                               "language": a["language"], "alias_norm": norm(a["alias"]),
                               "alias_key": key(a["alias"])})

    unmapped = Counter(n for r in rows for n in r["countries_unmapped"])
    step_rows = Step(SOURCE, "dishes", len(raw), len(rows), dict(dropped), notes={
        "text_description": "not carried into staging (licence)",
        "course_guess": dict(Counter(r["course_guess"] for r in rows)),
    })
    step_alias = Step(SOURCE, "aliases", len(rows), len(alias_rows), notes={
        "alias_field_status": dict(alias_status),
        "rows_with_alias": sum(1 for r in rows if r["alias_count"]),
        "junk_alias_entries_dropped": junk_total,
        "note": "rows_out = alias rows (one per alias), not dishes",
    })
    step_ctry = Step(SOURCE, "country_codes", len(rows), len(rows), notes={
        "rows_with_country_code": sum(1 for r in rows if r["country_codes"]),
        "rows_global": sum(1 for r in rows if r["is_global"]),
        "rows_without_any_country": sum(1 for r in rows if not r["countries_raw"]),
        "unmapped_labels": dict(unmapped.most_common()),
    })
    dups = [
        find_duplicates([r["name_key"] for r in rows], source=SOURCE, kind="same name key",
                        action="kept; flagged", labels=[r["name"] for r in rows]),
        find_duplicates([f"{a['row_idx']}|{a['alias_key']}" for a in alias_rows], source=SOURCE,
                        kind="same alias key twice in one dish", action="kept",
                        labels=[a["alias"] for a in alias_rows]),
    ]
    return rows, alias_rows, [step_rows, step_alias, step_ctry, *dups]
