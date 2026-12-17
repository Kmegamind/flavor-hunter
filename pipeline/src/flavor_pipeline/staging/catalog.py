"""Our dish catalog (master data): typed columns, validated dims and dietary statuses, ISO country codes.

Input: dishes_v2_llm_draft_master.csv (one row per dish) and the prototype's fh-data.extracted.json
(per-dish ISO country code under key `co`). Both paths come from configuration (see config.py).
"""

import csv
import json
from collections import Counter
from pathlib import Path
from typing import Any

from flavor_pipeline import countries
from flavor_pipeline.normalize import key, norm
from flavor_pipeline.quality import Duplicate, Step, find_duplicates

SOURCE = "catalog"
SOURCE_TAG = "flavor_hunter_catalog"

DIMS = ["sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat",
        "warm_earthy_spice", "herbaceous_green", "allium_pungent", "hardness", "elasticity",
        "fracturability", "adhesiveness_viscosity", "serving_temp", "funky_ferment", "bitter"]

DIETARY_ENUM = ("not_compatible", "variant_only", "unknown", "omit_on_request", "compatible")
# The 10 statuses already in the catalog ...
EXISTING_STATUSES = ["veg_status", "vegan_status", "gluten_status", "dairy_status", "peanut_status",
                     "treenut_status", "sesame_status", "fish_status", "pork_status", "halal_status"]
# ... plus the 3 added for v1 (docs/decisions.md: 13 rules; unlabelled = unknown = hidden).
NEW_STATUSES = ["shellfish_status", "egg_status", "soy_status"]
STATUSES = EXISTING_STATUSES + NEW_STATUSES

MEAL_ROLES = ("main", "snack", "dessert", "side", "small plate", "seasonal")
BOOL_COLS = ["gated", "eligible_after_consensus"]
_BOOLS = {"true": True, "false": False}

COLUMNS = (["dish_id", "concept_id", "source", "batch", "canonical_name", "variant_label", "name_norm",
            "name_key", "region", "subregion", "country_code", "country_name", "country_source",
            "meal_role", *BOOL_COLS, "rating_source", "label_version", *DIMS, *STATUSES,
            "hidden_ingredient_risks", "flavour_grammar"])
REJECT_COLUMNS = ["dish_id", "canonical_name", "errors"]


def load_csv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def load_country_codes(path: Path) -> dict[str, str]:
    """dish_id -> ISO alpha-2 code from the prototype data file (key `co`)."""
    data = json.loads(path.read_text(encoding="utf-8"))
    return {d["i"]: d["co"] for d in data["dishes"] if d.get("i") and d.get("co")}


def _blank(v: str | None) -> str | None:
    v = (v or "").strip()
    return v or None


def resolve_country(dish_id: str, region: str, co_by_id: dict[str, str]) -> tuple[str | None, str | None]:
    """(ISO code, how it was found). Prototype code first; else a region that is itself a country."""
    co = co_by_id.get(dish_id)
    if co:
        code = co.upper()
        try:
            countries.display_name(code)
        except KeyError:
            return None, "invalid_prototype_code"
        return code, "prototype"
    iso = countries.to_iso(region)
    if iso:
        return iso, "region"
    return None, None


def validate_row(r: dict[str, str], co_by_id: dict[str, str]) -> tuple[dict[str, Any] | None, list[str]]:
    """Return (typed row, []) or (None, errors). Error codes look like 'dim_out_of_range:sweet'."""
    errs: list[str] = []
    dish_id = _blank(r.get("dish_id"))
    name = _blank(r.get("canonical_name"))
    if not dish_id:
        errs.append("missing:dish_id")
    if not name:
        errs.append("missing:canonical_name")

    out: dict[str, Any] = {
        "dish_id": dish_id, "concept_id": _blank(r.get("concept_id")), "source": SOURCE_TAG,
        "batch": _blank(r.get("batch")), "canonical_name": name,
        "variant_label": _blank(r.get("variant_label")),
        "name_norm": norm(name), "name_key": key(name),
        "region": _blank(r.get("region")), "subregion": _blank(r.get("subregion")),
        "rating_source": _blank(r.get("rating_source")), "label_version": _blank(r.get("label_version")),
        "hidden_ingredient_risks": _blank(r.get("hidden_ingredient_risks")),
    }

    role = _blank(r.get("meal_role"))
    if role not in MEAL_ROLES:
        errs.append("invalid:meal_role")
    out["meal_role"] = role

    for c in BOOL_COLS:
        v = (r.get(c) or "").strip().lower()
        if v not in _BOOLS:
            errs.append(f"invalid_bool:{c}")
        out[c] = _BOOLS.get(v)

    for d in DIMS:
        raw = (r.get(d) or "").strip()
        try:
            x = float(raw)
        except ValueError:
            errs.append(f"dim_not_number:{d}")
            continue
        if not 0.0 <= x <= 1.0:  # also rejects NaN
            errs.append(f"dim_out_of_range:{d}")
            continue
        out[d] = x

    for c in EXISTING_STATUSES:
        v = (r.get(c) or "").strip()
        if v not in DIETARY_ENUM:
            errs.append(f"invalid_status:{c}")
        out[c] = v
    for c in NEW_STATUSES:
        v = (r.get(c) or "").strip()  # absent in the current catalog
        if v and v not in DIETARY_ENUM:
            errs.append(f"invalid_status:{c}")
        out[c] = v or "unknown"

    fg = (r.get("flavour_grammar") or "").strip()
    if fg:
        try:
            out["flavour_grammar"] = json.dumps(json.loads(fg), ensure_ascii=False, separators=(",", ":"))
        except json.JSONDecodeError:
            errs.append("invalid_json:flavour_grammar")
    else:
        out["flavour_grammar"] = None

    code, how = resolve_country(dish_id or "", out["region"] or "", co_by_id)
    if how == "invalid_prototype_code":
        errs.append("invalid:prototype_country_code")
    out["country_code"], out["country_source"] = code, how if code else None
    out["country_name"] = countries.display_name(code) if code else None

    return (None, errs) if errs else (out, [])


def stage(raw: list[dict[str, str]], co_by_id: dict[str, str]
          ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[Step | Duplicate]]:
    """Validate and type every row. Returns (clean rows, rejected rows, quality items)."""
    clean: list[dict[str, Any]] = []
    rejects: list[dict[str, Any]] = []
    dropped: Counter[str] = Counter()
    seen: set[str] = set()
    for r in raw:
        row, errs = validate_row(r, co_by_id)
        if row and row["dish_id"] in seen:
            errs = ["duplicate:dish_id"]
            row = None
        if row is None:
            dropped[errs[0]] += 1  # one reason per row: the first error found
            rejects.append({"dish_id": r.get("dish_id"), "canonical_name": r.get("canonical_name"),
                            "errors": errs})
            continue
        seen.add(row["dish_id"])
        clean.append(row)

    ids = {r.get("dish_id") for r in raw}
    validate = Step(SOURCE, "validate_and_type", len(raw), len(clean), dict(dropped), notes={
        "dims_checked": len(DIMS), "statuses_checked": len(EXISTING_STATUSES),
        "new_statuses_added_as_unknown": NEW_STATUSES,
    })
    src = Counter(r["country_source"] or "none" for r in clean)
    country = Step(SOURCE, "country_codes", len(clean), len(clean), notes={
        "from_prototype": src["prototype"], "from_region_name": src["region"],
        "no_country": src["none"],
        "no_country_dishes": [r["dish_id"] for r in clean if not r["country_code"]][:20],
        "prototype_codes_for_unknown_dishes": len(set(co_by_id) - ids),
        "distinct_countries": len({r["country_code"] for r in clean if r["country_code"]}),
    })
    status_counts = {c: dict(Counter(r[c] for r in clean)) for c in STATUSES}
    dietary = Step(SOURCE, "dietary_statuses", len(clean), len(clean),
                   notes={"rules": len(STATUSES), "unknown_per_rule": {c: v.get("unknown", 0)
                                                                     for c, v in status_counts.items()}})
    dups = [
        find_duplicates([r["name_key"] for r in clean], source=SOURCE, kind="same canonical name key",
                        action="kept; variants of one dish share a name", labels=[r["dish_id"] for r in clean]),
        find_duplicates([f"{r['name_key']}|{key(r['variant_label'])}" for r in clean], source=SOURCE,
                        kind="same name key + variant", action="kept; flagged for review",
                        labels=[r["dish_id"] for r in clean]),
    ]
    return clean, rejects, [validate, country, dietary, *dups]
