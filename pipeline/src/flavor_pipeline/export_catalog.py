"""Export the published catalog (marts.dim_dish + marts.dish_dietary) as one JSON file (#39).

The web app's exhaustive eligibility test (AC-07-22, `npm run test:catalog -- <file>` in apps/web) runs all
8,192 dietary rule sets on this file, so the safety test sees the catalog exactly as the marts publish it.

The export never makes a dish look safer than the marts say: statuses are copied unchanged (an unrecognised
status reaches the app as is, and the app hides the dish), and an incomplete catalog stops the export instead of
being filled in: a dish without all 13 rules, an unknown rule name, a duplicate row or a status row for a dish
that is not in dim_dish. The output is a build artefact: write it outside the repo or to a git-ignored folder.
"""

import json
import os
import tempfile
from collections import Counter
from collections.abc import Iterable, Mapping
from pathlib import Path

EXPORT_FORMAT = "flavor-hunter-catalog-export/1"

# Same names and order as DIETARY_RULES in apps/web/src/engine/types.ts and `rule` in dish_dietary.
DIETARY_RULES = ("vegetarian", "vegan", "halal", "pork_free", "dairy_free", "egg_free", "fish_free",
                 "shellfish_free", "tree_nut_free", "peanut_free", "gluten_free", "soy_free", "sesame_free")
FLAVOUR_DIMENSIONS = ("sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat",
                      "warm_earthy_spice", "herbaceous_green", "allium_pungent", "hardness", "elasticity",
                      "fracturability", "adhesiveness_viscosity", "serving_temp", "funky_ferment", "bitter")
DISH_COLUMNS = ("dish_id", "concept_id", "source", "canonical_name", "region", "meal_role", *FLAVOUR_DIMENSIONS,
                "flavour_grammar", "hidden_ingredient_risks", "numbing_level")


class ExportError(ValueError):
    """The marts are missing or do not describe a complete catalog; nothing is written."""


def build_export(dishes: Iterable[Mapping], dietary: Iterable[tuple[str, str, str]]) -> dict:
    """One JSON-ready document from dim_dish rows (dicts) and dish_dietary rows (dish_id, rule, status)."""
    by_id = {d["dish_id"]: d for d in dishes}
    if not by_id:
        raise ExportError("no dishes in marts.dim_dish")
    statuses: dict[str, dict[str, str]] = {dish_id: {} for dish_id in by_id}
    known_rules = set(DIETARY_RULES)
    for dish_id, rule, status in dietary:
        if dish_id not in statuses:
            raise ExportError(f"dish_dietary has a row for {dish_id!r}, which is not in dim_dish")
        if rule not in known_rules:
            raise ExportError(f"dish_dietary has an unknown rule {rule!r} for {dish_id!r}")
        if rule in statuses[dish_id]:
            raise ExportError(f"dish_dietary has a duplicate row for {dish_id!r} / {rule!r}")
        statuses[dish_id][rule] = status
    incomplete = {k: sorted(known_rules - set(v)) for k, v in statuses.items() if set(v) != known_rules}
    if incomplete:
        sample = dict(sorted(incomplete.items())[:5])
        raise ExportError(f"{len(incomplete)} dishes have missing rules in dish_dietary, e.g. {sample}")

    out = []
    for dish_id in sorted(by_id):
        d = by_id[dish_id]
        out.append({
            "dish_id": dish_id,
            "concept_id": d["concept_id"],
            "source": d["source"],
            "canonical_name": d["canonical_name"],
            "region": d["region"],
            "meal_role": d["meal_role"],
            "flavour": {k: None if d[k] is None else float(d[k]) for k in FLAVOUR_DIMENSIONS},
            "flavour_grammar": d["flavour_grammar"],
            "hidden_ingredient_risks": d["hidden_ingredient_risks"],
            "numbing_level": d["numbing_level"],
            "dietary": {rule: statuses[dish_id][rule] for rule in DIETARY_RULES},
        })
    counts = Counter(s for v in statuses.values() for s in v.values())
    return {"format": EXPORT_FORMAT, "n_dishes": len(out), "rules": list(DIETARY_RULES),
            "status_counts": dict(sorted(counts.items())), "dishes": out}


def read_marts(url: str) -> tuple[list[dict], list[tuple[str, str, str]]]:
    import psycopg
    from psycopg import sql
    from psycopg.rows import dict_row

    with psycopg.connect(url) as c:
        missing = [t for t in ("marts.dim_dish", "marts.dish_dietary")
                   if c.execute("select to_regclass(%s)", (t,)).fetchone()[0] is None]
        if missing:
            raise ExportError(f"{', '.join(missing)} not found: run `flavor-pipeline dbt build` first")
        cur = c.cursor(row_factory=dict_row)
        query = sql.SQL("select {} from marts.dim_dish order by dish_id").format(
            sql.SQL(", ").join(map(sql.Identifier, DISH_COLUMNS)))
        dishes = cur.execute(query).fetchall()
        dietary = c.execute("select dish_id, rule, status from marts.dish_dietary order by dish_id, rule").fetchall()
    return dishes, dietary


def write_json(doc: dict, out: Path) -> None:
    """Write atomically (temp file + rename), so a failed run never leaves a half-written export behind."""
    out.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=out.parent, prefix=f".{out.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)
            f.write("\n")
        os.replace(tmp, out)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def export_catalog(url: str, out: Path) -> dict:
    """Read the marts, check the catalog is complete, write `out`. Returns a summary (no dish rows)."""
    doc = build_export(*read_marts(url))
    write_json(doc, Path(out))
    return {"n_dishes": doc["n_dishes"], "status_counts": doc["status_counts"], "out": str(out)}
