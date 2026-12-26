"""The catalog file for the taste-model regression run (#280, AC-12-21, AC-12-31).

`flavor-pipeline export-regression-catalog --benchmarks <file> --benchmarks-sha256 <hex> [--out <file>]` writes one
`flavor-hunter-regression-catalog/1` JSON document, the format `npm run eval:regression`
(apps/web/scripts/taste-regression.ts) reads:

  {"format": "flavor-hunter-regression-catalog/1",
   "rows": [ {TodayRow fields (apps/web/src/engine/today/slots.ts), "eligibility": Dish (src/engine/types.ts)}, ...],
   "benchmarks": {"<version_id>": {"<slot>": ["<value>", ...], ...}, ...}}

Rows: one per `public.dishes` row (the published catalog the app reads, AC-11-42), mapped the way the app maps it
(apps/web/src/server/taste/taste-input.ts `engineRowOf`): the layer-3 slots of AC-12-13 (`a|b` joins), `family` from
the published column (AC-12-23), the shown common version (AC-11-53, AC-12-24), and `eligibility` with every
`public.dish_dietary` status copied unchanged and the row's `source` as published, so a `relabel_pending` dish stays
hidden (07, AC-11-49). The aroma slot string is left empty: the engine reads aroma from `flavour_sources`.

A dish with a null layer-3 slot input stops the export with the count and writes nothing (AC-12-31, spec rule 4).

Benchmarks (AC-12-31): PRIVATE. They come only from the file given with `--benchmarks`, never from the catalog (else
check (c) could never fail). The path must be outside the repo or git-ignored, its sha256 must equal the hex given,
and it must hold format `flavor-hunter-regression-benchmarks/1` with exactly 7 benchmarks of the 8 slots each. Every
input check runs before the database is touched. No benchmark file lives in the repo.

The output is a build artefact: outside the repo, or in a git-ignored folder (default data/staging/regression/).
"""

import hashlib
import json
import shutil
import subprocess
from collections.abc import Mapping
from pathlib import Path

from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.export_catalog import DIETARY_RULES, FLAVOUR_DIMENSIONS, write_json

EXPORT_FORMAT = "flavor-hunter-regression-catalog/1"
BENCHMARKS_FORMAT = "flavor-hunter-regression-benchmarks/1"
DEFAULT_OUT = REPO_ROOT / "data" / "staging" / "regression" / "regression-catalog.json"
# AC-12-21 (c): "the 7 benchmark dishes keep their slots".
BENCHMARK_COUNT = 7
# The 8 layer-3 slot names, as SLOT_NAMES in apps/web/src/engine/config/taste-constants.ts (names, not constants).
SLOT_NAMES = ("pattern_carrier", "main_plain", "pattern", "carrier", "main", "aroma", "texture", "format")
# The published inputs of the layer-3 slots (AC-12-13); aroma reads flavour_sources.
SLOT_INPUTS = ("pattern", "carrier", "crisp_element", "main_ingredient", "main_seasoned", "eat_format",
               "flavour_sources")
# Other fields the runner reads that must be filled after the load (spec rule 4).
REQUIRED_FIELDS = ("family", "meal_eligible", "is_common_version", "shown_common_version", "pop_global")

DISH_COLUMNS = (
    "dish_id", "concept_id", "source", "batch", "canonical_name", "variant_label", "region", "subregion",
    "country_code", "meal_role", "is_gated", "is_eligible_after_consensus", "rating_source", "label_version",
    *FLAVOUR_DIMENSIONS, "hidden_ingredient_risks", "flavour_grammar", "numbing_level", "make_time_min",
    "home_make_difficulty", "eat_out_us", *SLOT_INPUTS, "numbing", "family",
    "meal_eligible", "is_common_version", "shown_common_version", "pop_global", "pop_home_cn", "china_tier",
)


class RegressionExportError(ValueError):
    """An input is unsafe or incomplete; nothing is written."""


# ------------------------------------------------------------------------------------------------ input checks


def _not_committable(path: Path, what: str) -> None:
    """A path inside the repo has to be git-ignored (`git check-ignore` honours the index: a tracked file is refused).
    Path.resolve keeps an in-repo name such as `..notes` inside the repo."""
    path = Path(path).resolve()
    if not path.is_relative_to(REPO_ROOT.resolve()):
        return
    git = shutil.which("git")
    if git is None:
        raise RegressionExportError(f"{what} {path} is inside the repo and git is not available to confirm it is "
                                    "git-ignored")
    r = subprocess.run([git, "check-ignore", "-q", str(path)], cwd=REPO_ROOT,  # noqa: S603  fixed arguments
                       capture_output=True, check=False)
    if r.returncode != 0:
        raise RegressionExportError(f"{what} {path} is inside the repo and not git-ignored: use a git-ignored folder "
                                    f"such as {DEFAULT_OUT.parent} or a path outside the repo")


def check_output_path(out: Path) -> None:
    """The catalog file must never be committed."""
    _not_committable(out, "output")


def read_benchmarks(path: Path, sha256: str) -> dict[str, dict[str, list[str]]]:
    """The private benchmark file, checked: path, sha256, then format. Errors never quote the file's content."""
    path = Path(path)
    _not_committable(path, "benchmark file")
    if not path.is_file():
        raise RegressionExportError(f"benchmark file not found: {path}")
    data = path.read_bytes()
    got = hashlib.sha256(data).hexdigest()
    if got != str(sha256).strip().lower():
        raise RegressionExportError(f"benchmark file {path.name}: sha256 {got} does not match --benchmarks-sha256; "
                                    "the file changed or the hash is wrong")
    try:
        doc = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise RegressionExportError(f"benchmark file {path.name} is not valid JSON") from e
    if not isinstance(doc, Mapping) or doc.get("format") != BENCHMARKS_FORMAT:
        raise RegressionExportError(f"benchmark file {path.name}: format must be {BENCHMARKS_FORMAT!r}")
    bench = doc.get("benchmarks")
    if not isinstance(bench, Mapping) or len(bench) != BENCHMARK_COUNT:
        n = len(bench) if isinstance(bench, Mapping) else 0
        raise RegressionExportError(f"benchmark file {path.name}: needs exactly {BENCHMARK_COUNT} benchmarks, "
                                    f"found {n}")
    out: dict[str, dict[str, list[str]]] = {}
    for n, (vid, slots) in enumerate(bench.items(), start=1):
        if not isinstance(vid, str) or not vid or not isinstance(slots, Mapping) or set(slots) != set(SLOT_NAMES):
            raise RegressionExportError(f"benchmark file {path.name}: benchmark #{n} needs exactly the "
                                        f"{len(SLOT_NAMES)} slots {', '.join(SLOT_NAMES)}")
        for s in SLOT_NAMES:
            v = slots[s]
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                raise RegressionExportError(f"benchmark file {path.name}: benchmark #{n} slot {s} must be a list "
                                            "of strings")
        out[vid] = {s: list(slots[s]) for s in SLOT_NAMES}
    return out


# ------------------------------------------------------------------------------------------------ rows


def _num(v) -> float | None:
    return None if v is None else float(v)


def _grammar(raw) -> dict:
    """The flavour grammar as the app's loader reads it (src/server/catalog/snapshot.ts grammarFromJson)."""
    raw = raw if isinstance(raw, Mapping) else {}
    dims = set(FLAVOUR_DIMENSIONS)

    def item(i) -> dict:
        p = i.get("prominence")
        return {"ingredient": i["ingredient"],
                "prominence": p if isinstance(p, (int, float)) and not isinstance(p, bool) else 0,
                "drives": [d for d in i.get("drives") or [] if isinstance(d, str) and d in dims],
                "optional": i.get("optional") is True}

    return {t: [item(i) for i in raw.get(t) or [] if isinstance(i, Mapping) and isinstance(i.get("ingredient"), str)]
            for t in ("base", "body", "accent")}


def build_rows(dishes: list[Mapping], dietary: list[tuple[str, str, str]]) -> list[dict]:
    """Runner rows from public.dishes rows (dicts) and public.dish_dietary rows. Raises instead of filling in."""
    by_id = {d["dish_id"]: d for d in dishes}
    if not by_id:
        raise RegressionExportError("no dishes in public.dishes: publish the catalog first")
    null_slots = sorted(k for k, d in by_id.items() if any(d[c] is None for c in SLOT_INPUTS))
    if null_slots:
        raise RegressionExportError(f"{len(null_slots)} published dishes have a null layer-3 slot input "
                                    f"({', '.join(SLOT_INPUTS)}); nothing written. Expected 0 after the v2.4 load")
    missing = sorted(k for k, d in by_id.items() if any(d[c] is None for c in REQUIRED_FIELDS))
    if missing:
        raise RegressionExportError(f"{len(missing)} published dishes have a null field the runner reads "
                                    f"({', '.join(REQUIRED_FIELDS)}); nothing written")
    statuses: dict[str, dict[str, str]] = {k: {} for k in by_id}
    for dish_id, rule, status in dietary:
        if dish_id not in statuses or rule not in DIETARY_RULES or rule in statuses[dish_id]:
            raise RegressionExportError(f"dish_dietary row {dish_id!r} / {rule!r} is unknown or duplicated")
        statuses[dish_id][rule] = status
    incomplete = [k for k, v in statuses.items() if len(v) != len(DIETARY_RULES)]
    if incomplete:
        raise RegressionExportError(f"{len(incomplete)} dishes have missing rules in dish_dietary")

    rows = []
    for dish_id in sorted(by_id):
        d = by_id[dish_id]
        flavour = {k: _num(d[k]) for k in FLAVOUR_DIMENSIONS}
        grammar = _grammar(d["flavour_grammar"])
        sources = {k: float(v) for k, v in d["flavour_sources"].items()}
        numbing = d["numbing"] if d["numbing"] is not None else (d["numbing_level"] or 0)
        rows.append({
            "version_id": dish_id,
            "concept_id": d["concept_id"],
            "country": d["country_code"] or "",
            "family": d["family"],
            "dims": flavour,
            "slots": {
                "pattern_carrier": f"{d['pattern']}|{d['carrier']}",
                "main_plain": f"{d['main_ingredient']}|{d['main_seasoned']}",
                "pattern": d["pattern"],
                "carrier": d["carrier"],
                "main": d["main_ingredient"],
                "aroma": "",  # not read: the engine's aroma is aromaOf(flavour_sources) (AC-12-13)
                "texture": d["crisp_element"],
                "format": d["eat_format"],
            },
            "flavour_grammar": grammar,
            "flavour_sources": sources,
            "pop_global": float(d["pop_global"]),
            "pop_home_CN": _num(d["pop_home_cn"]),
            "meal_eligible": d["meal_eligible"],
            "is_common_version": d["is_common_version"],
            "shown_common_version": d["shown_common_version"],
            "gated": d["is_gated"],
            "numbing": numbing,
            "pattern": d["pattern"],
            "carrier": d["carrier"],
            "main_ingredient": d["main_ingredient"],
            "meal_role": d["meal_role"],
            "home_tier": d["china_tier"],
            "region": d["region"],
            # null = unknown make time; the runner reads it as not cookable, as the app does (engineRowOf)
            "make_time_min": d["make_time_min"],
            "name": d["canonical_name"],
            "eligibility": {
                "dishId": dish_id,
                "conceptId": d["concept_id"],
                "source": d["source"],  # relabel_pending stays not recommendable (AC-11-49)
                "batch": d["batch"],
                "canonicalName": d["canonical_name"],
                "variantLabel": d["variant_label"],
                "region": d["region"],
                "subregion": d["subregion"],
                "countryCode": d["country_code"],
                "mealRole": d["meal_role"],
                "isGated": d["is_gated"],
                "isEligibleAfterConsensus": d["is_eligible_after_consensus"],
                "ratingSource": d["rating_source"],
                "labelVersion": d["label_version"],
                "flavour": flavour,
                "dietary": dict(statuses[dish_id]),  # unchanged (07)
                "hiddenIngredientRisks": d["hidden_ingredient_risks"],
                "flavourGrammar": grammar,
                "numbingLevel": d["numbing_level"],
                "makeTimeMin": d["make_time_min"],
                "homeMakeDifficulty": d["home_make_difficulty"],
                "eatOutUs": d["eat_out_us"],
            },
        })
    return rows


def read_catalog(url: str) -> tuple[list[dict], list[tuple[str, str, str]]]:
    import psycopg
    from psycopg import sql
    from psycopg.rows import dict_row

    with psycopg.connect(url) as c:
        cur = c.cursor(row_factory=dict_row)
        query = sql.SQL("select {} from public.dishes order by dish_id").format(
            sql.SQL(", ").join(map(sql.Identifier, DISH_COLUMNS)))
        dishes = cur.execute(query).fetchall()
        dietary = c.execute("select dish_id, rule, status from public.dish_dietary order by dish_id, rule").fetchall()
    return dishes, dietary


def export_regression_catalog(url: str, out: Path = DEFAULT_OUT, *, benchmarks: Path,
                              benchmarks_sha256: str) -> dict:
    """Check every input, read the published catalog, write `out` atomically. Returns counts only (no rows)."""
    out = Path(out)
    check_output_path(out)
    bench = read_benchmarks(Path(benchmarks), benchmarks_sha256)
    rows = build_rows(*read_catalog(url))
    write_json({"format": EXPORT_FORMAT, "rows": rows, "benchmarks": bench}, out)
    return {"out": str(out), "n_rows": len(rows), "n_benchmarks": len(bench)}
