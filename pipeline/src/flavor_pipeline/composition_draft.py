"""Spot check of the draft composition of the relabel_pending dishes, and its gate (#264, AC-11-56 [safety]).

The draft composition is the delivered relabel grammar of each relabel_pending dish (dbt
`intermediate.int_composition_draft`, AC-11-55); its draft ingredient and dietary rows are built by the same macros
as the catalog rows. Nothing here calls an LLM. Two steps, the same shape as origin_draft:

1. `python -m flavor_pipeline.composition_draft sheet` (needs DATABASE_URL, after `dbt build`) writes, into the
   git-ignored `data/external/composition_draft/`:
   - `spot_check_composition.csv`: about SAMPLE_SIZE rows, one per pending dish: (1) the pending commons (the
     relabel_pending row that is its concept's delivered is_common_version, when the concept has a catalog row);
     (2) every dish the label-composition check (AC-11-51 on the draft: variant_label, the `<variant>` part of the
     id and version_note against the draft ingredients) lists; (3) a seeded sample (`sample_rows`) weighted to
     ASIAN_REGIONS, with up to FAMOUS_MAX of the most popular pending US, French and Italian dishes. Forced rows
     are never capped. A few preamble lines (the hidden forms per rule to ask about) come before the CSV header.
   - `drafts.csv`: every pending dish's current draft (label_version, draft_sha256, is_structure_known, country)
     and whether the sheet must hold it, so the gate needs no database.
   The command prints counts only.
2. `gate(draft_dir)`, called by `flavor-pipeline run` / `stage`: approves nothing unless the sheet is complete
   (every row `ok` or `wrong`), holds every required row and at least min(SAMPLE_SIZE, pending) rows, every row's
   draft_sha256 still equals the draft, and zero rows are `wrong`. Then it approves every pending dish whose draft
   has a known structure and a country (a code, or the side file's `shared`). The rows go to the staging file
   `composition_draft_approvals.csv` -> raw.composition_draft_approvals; dbt switches a dish only while its
   approval still matches its current draft (stg_catalog__dishes).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import math
import random
import sys
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from flavor_pipeline import lexicon as lx
from flavor_pipeline.normalize import norm
from flavor_pipeline.quality import Step

SOURCE = "composition_draft"
DRAFT_DIR = "composition_draft"
SHEET_FILE = "spot_check_composition.csv"
DRAFTS_FILE = "drafts.csv"
SAMPLE_SIZE = 10  # owner decision 2026-12-26; the owner may ask for a larger sheet
DEFAULT_SEED = 264
ASIAN_SHARE = 0.6  # at least 6 of every 10 sampled rows come from ASIAN_REGIONS, at least half of those from China
CHINA = "China"
# East, Southeast and South Asian regions of the catalog (coordinator 2026-12-26)
ASIAN_REGIONS = ("China", "Japan", "Korea", "Thailand", "Vietnam", "Philippines", "Malaysia, Singapore, Indonesia",
                 "Myanmar, Cambodia, Laos", "India", "Other South Asia")
FAMOUS_REGIONS = ("United States", "France", "Italy")
FAMOUS_MAX = 2
VERDICTS = ("ok", "wrong")
APPROVAL_COLUMNS = ["dish_id", "label_version", "draft_sha256", "sheet_sha256", "approved_at"]
DRAFTS_COLUMNS = ["dish_id", "label_version", "draft_sha256", "is_structure_known", "country_code", "country_source",
                  "required"]
# dbt rule name -> ingredient lexicon rule key (same order as the catalog's *_status columns)
RULES: dict[str, str] = {
    "vegetarian": "veg", "vegan": "vegan", "gluten_free": "gluten", "dairy_free": "dairy",
    "peanut_free": "peanut", "tree_nut_free": "treenut", "sesame_free": "sesame", "fish_free": "fish",
    "pork_free": "pork", "halal": "halal", "shellfish_free": "shellfish", "egg_free": "egg", "soy_free": "soy",
}
# rules whose every term (not only hidden forms and may-contain terms) is flagged in hidden_found (AC-11-56)
ALL_TERMS_FLAGGED = ("peanut", "treenut", "sesame")
SHEET_COLUMNS = ["dish_id", "picked_as", "canonical_name", "variant_label", "version_note", "country_code", "region",
                 "meal_role", "draft_ingredients", "hidden_found", "label_warn", *RULES, "draft_sha256", "verdict",
                 "note"]


# ---------------------------------------------------------------- sampling

def _asian_target(n: int) -> int:
    """ceil(0.6 n): "at least 6 of every 10" rounds up (review round 2, coordinator 2026-12-27)."""
    return min(n, math.ceil(ASIAN_SHARE * n))


def sample_rows(candidates: Sequence[dict[str, Any]], n: int, seed: int) -> list[dict[str, Any]]:
    """A seeded sample of n candidates (dicts with dish_id, region and optionally pop_global), weighted to Asian
    regions: ceil(0.6 n) rows from ASIAN_REGIONS when there are enough, at least half of them from China; up to
    FAMOUS_MAX rows the US, French and Italian candidates with the highest pop_global; the rest seeded random (never
    from the non-China Asian regions while others are left, so China keeps its half). Fewer Asian candidates: all
    of them, and the rest from other dishes. n or fewer candidates: all of them. Sorted by dish_id."""
    pool = sorted(candidates, key=lambda c: c["dish_id"])
    if len(pool) <= n:
        return pool
    rng = random.Random(seed)  # noqa: S311  a reproducible sample, not a secret
    china = [c for c in pool if c["region"] == CHINA]
    other_asian = [c for c in pool if c["region"] in ASIAN_REGIONS and c["region"] != CHINA]
    rng.shuffle(china)
    rng.shuffle(other_asian)
    target = _asian_target(n)
    n_china = min(len(china), (target + 1) // 2)
    n_other = min(len(other_asian), target - n_china)
    n_china = min(len(china), target - n_other)
    picked = china[:n_china] + other_asian[:n_other]
    taken = {c["dish_id"] for c in picked}
    famous = sorted((c for c in pool if c["region"] in FAMOUS_REGIONS),
                    key=lambda c: (-float(c.get("pop_global") or 0), c["dish_id"]))
    for c in famous[:min(FAMOUS_MAX, n - len(picked))]:
        picked.append(c)
        taken.add(c["dish_id"])
    rest = [c for c in pool if c["dish_id"] not in taken and c not in other_asian]
    rng.shuffle(rest)
    rest_asian = [c for c in other_asian if c["dish_id"] not in taken]
    picked += (rest + rest_asian)[:n - len(picked)]
    return sorted(picked, key=lambda c: c["dish_id"])


# ---------------------------------------------------------------- lexicon checks

def _terms_found(text: str, lex: dict) -> set[str]:
    """Every lexicon term found in the text (rule terms, hidden forms and may-contain terms outside the rule's
    exceptions; skip synonyms; numbing terms): the term set of the AC-11-51 label-composition check."""
    t = norm(text or "")
    if not t:
        return set()
    found: set[str] = set()
    for entry in lex["rules"].values():
        found |= set(lx._found(t, (*entry["terms"], *entry["hidden_forms"], *entry["may_contain"]),
                               entry["exceptions"]))
    found |= set(lx._found(t, (s for canon, syns in lex["skip_synonyms"].items() for s in (canon, *syns)), ()))
    found |= set(lx._found(t, lex["numbing_terms"], ()))
    return found


def label_warn(variant_label: str | None, dish_id: str, version_note: str | None, ingredients: Sequence[str],
               lex: dict) -> list[str]:
    """AC-11-51 on a pending dish against its draft composition (AC-11-56): lexicon terms its variant_label, the
    `<variant>` part of its id or its version_note name that no draft ingredient names (terms compared strictly)."""
    named = set()
    for text in (variant_label, dish_id.split("/", 1)[1] if "/" in dish_id else "", version_note):
        named |= _terms_found(text or "", lex)
    have = set()
    for ing in ingredients:
        have |= _terms_found(ing, lex)
    return sorted(named - have)


def hidden_found(ingredients: Sequence[str], lex: dict) -> list[str]:
    """`term (rule)` for every hidden form and may-contain term (and every peanut, tree nut and sesame term) that
    the draft ingredients match, outside the rule's exceptions."""
    out = set()
    for rule, entry in lex["rules"].items():
        terms = [*entry["hidden_forms"], *entry["may_contain"]]
        if rule in ALL_TERMS_FLAGGED:
            terms += entry["terms"]
        for ing in ingredients:
            for term in lx._found(norm(ing or ""), terms, entry["exceptions"]):
                out.add(f"{term} ({rule})")
    return sorted(out)


# ---------------------------------------------------------------- the sheet

def _pending_from_db(url: str) -> tuple[list[dict[str, Any]], dict[str, list[tuple]], dict[str, dict[str, str]]]:
    import psycopg

    with psycopg.connect(url) as conn:
        cur = conn.execute(
            """select d.dish_id, d.concept_id, d.canonical_name, d.variant_label, d.version_note, d.country_code,
                      d.country_source, d.region, d.meal_role, d.pop_global, d.is_common_version,
                      exists (select 1 from marts.dim_dish c
                              where c.concept_id = d.concept_id and c.source = 'catalog') as concept_has_catalog,
                      x.label_version, x.draft_sha256, x.is_structure_known
                 from marts.dim_dish d
                 join intermediate.int_composition_draft x on x.dish_id = d.dish_id
                where d.source = 'relabel_pending'
                order by d.dish_id""")
        cols = [c.name for c in cur.description]
        dishes = [dict(zip(cols, r, strict=True)) for r in cur.fetchall()]
        ingredients: dict[str, list[tuple]] = {}
        for dish_id, tier, ingredient, optional in conn.execute(
                """select dish_id, tier, ingredient, is_optional from intermediate.int_dish_ingredients_draft
                    order by dish_id, case tier when 'base' then 1 when 'body' then 2 else 3 end, position"""):
            ingredients.setdefault(dish_id, []).append((tier, ingredient, optional))
        statuses: dict[str, dict[str, str]] = {}
        for dish_id, rule, status in conn.execute(
                "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft"):
            statuses.setdefault(dish_id, {})[rule] = status
    return dishes, ingredients, statuses


def _country_ok(d: dict[str, Any]) -> bool:
    return bool((d.get("country_code") or "").strip()) or d.get("country_source") == "shared"


def write_sheet(url: str, draft_dir: Path, seed: int = DEFAULT_SEED) -> Path:
    """Write the spot-check sheet and the drafts file into draft_dir; return the sheet path."""
    path, _ = _write_sheet(url, Path(draft_dir), seed)
    return path


def _write_sheet(url: str, draft_dir: Path, seed: int) -> tuple[Path, dict[str, int]]:
    lex = lx.load_lexicon()
    dishes, ingredients, statuses = _pending_from_db(url)
    warns: dict[str, list[str]] = {}
    for d in dishes:
        names = [i[1] for i in ingredients.get(d["dish_id"], [])]
        warns[d["dish_id"]] = label_warn(d["variant_label"], d["dish_id"], d["version_note"], names, lex)
    commons = {d["dish_id"] for d in dishes if d["is_common_version"] and d["concept_has_catalog"]}
    hits = {k for k, v in warns.items() if v}
    forced = commons | hits
    pool = [{"dish_id": d["dish_id"], "region": d["region"], "pop_global": d["pop_global"]}
            for d in dishes if d["dish_id"] not in forced]
    n_sample = max(0, SAMPLE_SIZE - len(forced))
    sampled = {c["dish_id"] for c in sample_rows(pool, n_sample, seed)} if n_sample else set()
    asian_in_pool = sum(1 for c in pool if c["region"] in ASIAN_REGIONS)
    chosen = [d for d in dishes if d["dish_id"] in forced | sampled]

    def picked_as(dish_id: str) -> str:
        return "; ".join(k for k, ok in (("common", dish_id in commons), ("label_check", dish_id in hits),
                                         ("sample", dish_id in sampled)) if ok)

    rows = []
    for d in chosen:
        ing = ingredients.get(d["dish_id"], [])
        rows.append({
            "dish_id": d["dish_id"], "picked_as": picked_as(d["dish_id"]), "canonical_name": d["canonical_name"],
            "variant_label": d["variant_label"] or "", "version_note": d["version_note"] or "",
            "country_code": d["country_code"] or "", "region": d["region"] or "", "meal_role": d["meal_role"] or "",
            "draft_ingredients": " | ".join(f"{t}: {i}" + (" (optional)" if o else "") for t, i, o in ing),
            "hidden_found": "; ".join(hidden_found([i[1] for i in ing], lex)),
            "label_warn": "; ".join(warns[d["dish_id"]]),
            **{rule: statuses.get(d["dish_id"], {}).get(rule, "") for rule in RULES},
            "draft_sha256": d["draft_sha256"], "verdict": "", "note": "",
        })
    pre = [
        "# Spot check of the draft composition (issue #264, AC-11-56). Mark every row's verdict `ok` or `wrong`.",
        "# wrong = the dish as commonly made contains an ingredient of one of the 13 rules (a term or a hidden form)",
        "# that its draft does not show, or its label or version_note names an ingredient its draft lacks.",
        f"# seed {seed}; {len(rows)} rows: {len(commons)} pending commons, {len(hits)} label-check hits, "
        f"{len(sampled)} sampled; {len(dishes)} pending dishes in all.",
        "# Hidden forms to ask about for every row, per rule:",
        *(f"# {rule}: " + ", ".join(lex["rules"][key]["hidden_forms"]) for rule, key in RULES.items()),
    ]
    if asian_in_pool < _asian_target(SAMPLE_SIZE):
        pre.append(f"# Note: the pending pool has fewer than {_asian_target(SAMPLE_SIZE)} Asian dishes to sample "
                   f"({asian_in_pool}); the sample takes all of them and fills the rest from other dishes.")
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=SHEET_COLUMNS, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    draft_dir.mkdir(parents=True, exist_ok=True)
    sheet = draft_dir / SHEET_FILE
    sheet.write_text("\n".join(pre) + "\n" + buf.getvalue(), encoding="utf-8")
    with (draft_dir / DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        dw = csv.DictWriter(f, fieldnames=DRAFTS_COLUMNS, lineterminator="\n")
        dw.writeheader()
        for d in dishes:
            dw.writerow({"dish_id": d["dish_id"], "label_version": d["label_version"],
                         "draft_sha256": d["draft_sha256"], "is_structure_known": str(bool(d["is_structure_known"])),
                         "country_code": d["country_code"] or "", "country_source": d["country_source"] or "",
                         "required": str(d["dish_id"] in forced)})
    counts = {"pending": len(dishes), "sheet_rows": len(rows), "commons": len(commons), "label_check_hits": len(hits),
              "sampled": len(sampled), "structure_unknown": sum(1 for d in dishes if not d["is_structure_known"]),
              "without_country": sum(1 for d in dishes if not _country_ok(d))}
    return sheet, counts


def read_sheet(path: Path) -> list[dict[str, str]]:
    """The sheet's rows, skipping the preamble lines before the header (the first line starting with `dish_id,`)."""
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    idx = next((i for i, ln in enumerate(lines) if ln.startswith("dish_id,")), None)
    if idx is None:
        return []
    return list(csv.DictReader(io.StringIO("".join(lines[idx:]))))


# ---------------------------------------------------------------- the gate

def gate(draft_dir: Path) -> tuple[list[dict[str, Any]], Step]:
    """Approval rows for raw.composition_draft_approvals: every pending dish with a known structure and a country,
    after a complete, unchanged spot check with zero `wrong`; else none."""
    draft_dir = Path(draft_dir)
    drafts_path, sheet_path = draft_dir / DRAFTS_FILE, draft_dir / SHEET_FILE
    drafts: list[dict[str, str]] = []
    if drafts_path.exists():
        with drafts_path.open(newline="", encoding="utf-8") as f:
            drafts = list(csv.DictReader(f))
    notes: dict[str, Any] = {}

    def result(status: str, rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], Step]:
        notes["status"] = status
        return rows, Step(SOURCE, "composition_draft_gate", len(drafts), len(rows), notes=notes)

    if not drafts:
        return result("no_drafts", [])
    if not sheet_path.exists():
        return result("spot_check_missing", [])
    sheet = read_sheet(sheet_path)
    verdicts = [(r.get("verdict") or "").strip().lower() for r in sheet]
    if not sheet or any(v not in VERDICTS for v in verdicts):
        notes["unmarked_rows"] = sum(1 for v in verdicts if v not in VERDICTS)
        return result("spot_check_incomplete", [])
    by_id = {d["dish_id"]: d for d in drafts}
    ids = [r.get("dish_id", "") for r in sheet]
    if len(set(ids)) != len(ids) or any(
            i not in by_id or (r.get("draft_sha256") or "") != by_id[i]["draft_sha256"] for i, r in zip(
                ids, sheet, strict=True)):
        return result("spot_check_does_not_match_drafts", [])
    required = {d["dish_id"] for d in drafts if d["required"] == "True"}
    if not required <= set(ids) or len(ids) < min(SAMPLE_SIZE, len(drafts)):
        notes["required_missing"] = len(required - set(ids))
        return result("spot_check_missing_required_rows", [])
    wrong = verdicts.count("wrong")
    notes["spot_check"] = {"checked": len(sheet), "wrong": wrong,
                           "upper_bound_95": round(1 - 0.05 ** (1 / len(sheet)), 4) if not wrong else None}
    if wrong:
        return result("spot_check_failed", [])
    sheet_sha = hashlib.sha256(sheet_path.read_bytes()).hexdigest()
    approved_at = datetime.now(UTC).isoformat(timespec="seconds")
    rows, structure_unknown, no_country = [], 0, 0
    for d in drafts:
        if d["is_structure_known"] != "True":
            structure_unknown += 1
            continue
        if not (d["country_code"].strip() or d["country_source"] == "shared"):
            no_country += 1
            continue
        rows.append({"dish_id": d["dish_id"], "label_version": d["label_version"],
                     "draft_sha256": d["draft_sha256"], "sheet_sha256": sheet_sha, "approved_at": approved_at})
    notes.update(not_approved_structure_unknown=structure_unknown, not_approved_without_country=no_country)
    return result("approved", rows)


# ---------------------------------------------------------------- command line

def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m flavor_pipeline.composition_draft",
                                description=__doc__.split("\n")[0])
    p.add_argument("cmd", choices=["sheet", "status"])
    p.add_argument("--external-dir", type=Path, default=None, help="default: the pipeline config's external dir")
    p.add_argument("--database-url", default=None, help="default: DATABASE_URL")
    p.add_argument("--seed", type=int, default=DEFAULT_SEED, help="sample seed; use a new one for a fresh sheet")
    args = p.parse_args(argv)
    if args.external_dir is None:
        from flavor_pipeline.config import load_config
        args.external_dir = load_config().external_dir
    d = Path(args.external_dir) / DRAFT_DIR
    if args.cmd == "status":
        _, step = gate(d)
        print(f"gate: {step.notes.get('status')}; pending drafts {step.rows_in}; approvals {step.rows_out}")
        return 0
    from flavor_pipeline.database import resolve_database_url

    _, counts = _write_sheet(args.database_url or resolve_database_url(), d, args.seed)
    print(f"sheet written to {DRAFT_DIR}/{SHEET_FILE} under the external dir: {counts['sheet_rows']} rows "
          f"({counts['commons']} pending commons, {counts['label_check_hits']} label-check hits, "
          f"{counts['sampled']} sampled) of {counts['pending']} relabel_pending dishes")
    print(f"never switch: {counts['structure_unknown']} with no known structure, {counts['without_country']} without "
          "a country; mark every row ok or wrong, then run `flavor-pipeline run` (or `stage`) and `load`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
