"""LLM labelling of shellfish, egg and soy, behind a human spot-check gate (#96, AC-11-15 [safety]).

Shellfish, egg and soy are `unknown` for most dishes: the catalog never labelled them, and ingredient evidence only
sets `not_compatible` (AC-11-13). This step asks DeepSeek, once and by hand, for a status per dish and rule, with
the dish's flavour grammar and hidden-ingredient-risk note as input. Its files are external data (git-ignored), in
<external dir>/llm_dietary_labels/:

  labels.json                  every answer: {dish_id, rule, status, reason, meal_role, region, source = llm_draft,
                               label_version, model, prompt_version}
  spot_check_<rule>.csv        per rule, a seeded sample of 100 `compatible` mains stratified by region, for a person
                               to mark each row `ok` (the dish really is free of it) or `wrong` (false compatible)

Safety, in three layers:
  1. draft(): an LLM `compatible` becomes `unknown` when anything in the grammar (optional or not) or in the risk
     note matches the rule's ingredient lexicon at all (term, hidden form or may-contain).
  2. gate(): `flavor-pipeline run` / `stage` loads a rule's `compatible` labels only when its sheet is present,
     every row is marked, it has at least 100 rows, every row is a distinct `compatible` main of that rule in
     labels.json, and no row is `wrong`. Otherwise they stay `unknown` (hidden from users with that rule).
     `not_compatible` labels only hide dishes and load without the spot check. `unknown` answers are not loaded.
  3. dbt (int_dietary_derived): an LLM label only fills a status still `unknown` after the catalog label,
     ingredient evidence and definitions; `compatible` again only with no lexicon hit at all.
The report states what a clean spot check means: 0 of 100 bounds the false-compatible rate below about 3 %
(one-sided 95 % upper bound), not at zero.

    uv run --project pipeline python -m flavor_pipeline.label status
    uv run --project pipeline python -m flavor_pipeline.label draft --owner-approved   # the owner only: spends
                                                                                       # API credit; needs
                                                                                       # DATABASE_URL, DEEPSEEK_API_KEY

The prompt carries dish names, places, ingredients and risk notes only (no user data, no catalog ids). The API key
is read from the environment and is never printed or written.
"""

import argparse
import csv
import json
import math
import os
import random
from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from flavor_pipeline import lexicon as lx
from flavor_pipeline.io import utc_now
from flavor_pipeline.native_draft import API_KEY_VAR, MODEL, deepseek
from flavor_pipeline.quality import Step

__all__ = ["API_KEY_VAR", "MODEL", "deepseek"]

SOURCE = "llm_draft"
LABEL_VERSION = "llm-allergens-v1"
PROMPT_VERSION = "dietary-label-v1"
LABEL_DIR = "llm_dietary_labels"
LABELS_FILE = "labels.json"
SAMPLE_SIZE = 100
SEED = 96
RULES = ("shellfish_free", "egg_free", "soy_free")
LEXICON_KEY = {"shellfish_free": "shellfish", "egg_free": "egg", "soy_free": "soy"}
STATUSES = ("compatible", "not_compatible", "unknown")
CAUTION = {"not_compatible": 0, "unknown": 1, "compatible": 2}  # a repeated answer keeps the most cautious one
LOADED = ("compatible", "not_compatible")
LABEL_COLUMNS = ["dish_id", "rule", "status", "reason", "meal_role", "region", "source", "label_version", "model",
                 "prompt_version"]
LOAD_COLUMNS = ["dish_id", "rule", "status", "source", "label_version", "model", "prompt_version"]
SHEET_COLUMNS = ["rule", "dish_id", "canonical_name", "place", "region", "ingredients", "hidden_ingredient_risks",
                 "llm_status", "llm_reason", "verdict", "note"]
VERDICTS = ("ok", "wrong")

# One written definition per rule. The DeepSeek path above uses the three of RULES; the Claude labels of the
# relabel-era dishes (#431, AC-11-107 Who labels; flavor_pipeline/label/claude.py) use all 13. The fish rule keeps its
# legacy meaning, no fish and no shellfish (07 AC-07-09); halal follows Open question 10 of
# docs/features/11-data-model.md (stricter: no meat or poultry at all).
RULE_DEFINITIONS = {
    "vegetarian": (
        "Vegetarian: no meat, poultry, fish or shellfish in any form, including hidden forms such as meat or bone "
        "stock, fish sauce, shrimp paste, oyster sauce, dashi, anchovy, lard, tallow, gelatin and other animal "
        "fats. Dairy, egg and honey are allowed."),
    "vegan": (
        "Vegan: no animal product in any form: no meat, poultry, fish or shellfish, no dairy (milk, butter, ghee, "
        "cream, cheese, yogurt, whey), no egg and no honey, including hidden forms such as stock, fish sauce, "
        "shrimp paste, oyster sauce, lard, gelatin, egg noodles and egg wash."),
    "halal": (
        "Halal (Claude labels, Open question 10): no meat or poultry at all (how an animal was slaughtered cannot "
        "be known), no pork or lard in any form, and no alcohol (wine, beer, spirits, rice wine, mirin, cooking "
        "wine). A dish with any meat or poultry is unknown, never compatible."),
    "pork_free": (
        "Pork-free: no pork in any form, including ham, bacon, lard, pork fat, pork stock, chorizo and other "
        "pork sausages, char siu and pork-based fillings."),
    "dairy_free": (
        "Dairy-free: no milk from any animal in any form, including butter, ghee, cream, cheese, yogurt, whey, "
        "casein, condensed milk and milk powder. Coconut milk and other plant milks are allowed."),
    "fish_free": (
        "Fish-free (legacy meaning): no fish and no shellfish in any form, including hidden forms such as fish "
        "sauce, anchovy, bonito flakes, dashi, fish stock, shrimp paste, dried shrimp, oyster sauce and XO sauce."),
    "shellfish_free": (
        "Shellfish-free: no crustaceans (shrimp, prawn, crab, lobster, crayfish, krill) and no molluscs (clam, "
        "mussel, oyster, scallop, squid, octopus, cuttlefish, snail, abalone) in any form, including hidden forms "
        "such as shrimp paste, dried shrimp, oyster sauce, XO sauce, seafood stock and shrimp-based fish sauce."),
    "egg_free": (
        "Egg-free: no egg from any bird in any form, including hidden forms such as egg noodles, fresh pasta, "
        "mayonnaise, aioli, egg wash, batter or breading bound with egg, custard, meringue and egg-enriched bread."),
    "soy_free": (
        "Soy-free: no soybean in any form, including hidden forms such as soy sauce, tamari, tofu, tempeh, miso, "
        "doenjang, gochujang, natto, edamame, yuba, soy milk, hoisin and other soybean pastes, and soy lecithin."),
    "tree_nut_free": (
        "Tree-nut-free: no tree nut in any form (almond, cashew, walnut, pecan, pistachio, hazelnut, macadamia, "
        "Brazil nut, pine nut, chestnut), including nut butters, nut oils, nut flours, marzipan, praline and pesto "
        "made with nuts. Coconut and peanut are not tree nuts here (peanut has its own rule)."),
    "peanut_free": (
        "Peanut-free: no peanut (groundnut) in any form, including peanut oil, peanut butter, satay and peanut "
        "sauces, crushed peanuts as a garnish and peanut flour."),
    "gluten_free": (
        "Gluten-free: no wheat, barley, rye or spelt in any form (flour, noodles, bread, breadcrumbs, couscous, "
        "bulgur, seitan, semolina, malt), and no soy sauce or other sauce brewed with wheat."),
    "sesame_free": (
        "Sesame-free: no sesame in any form, including sesame seeds, sesame oil, tahini, sesame paste, gomasio and "
        "breads or buns topped with sesame."),
}

Messages = list[dict[str, str]]
Complete = Callable[[Messages], dict[str, Any]]


@dataclass(frozen=True)
class DishIn:
    dish_id: str
    canonical_name: str
    place: str
    region: str
    meal_role: str
    flavour_grammar: Any = field(default=None, hash=False)
    hidden_ingredient_risks: str | None = None


def upper_bound_95(n: int) -> float:
    """One-sided 95 % (Clopper-Pearson) upper bound on a rate when 0 events were seen in n trials."""
    return 1 - 0.05 ** (1 / n)


def _bound_text(n: int) -> str:
    return f"{100 * upper_bound_95(n):.1f} % (95 % upper bound), not zero"


def ingredients(d: DishIn) -> list[dict[str, Any]]:
    """Grammar items as [{ingredient, optional}], in grammar order; anything malformed is skipped."""
    out: list[dict[str, Any]] = []
    g = d.flavour_grammar
    for part in (g.values() if isinstance(g, dict) else []):
        for item in part if isinstance(part, list) else []:
            name = item.get("ingredient") if isinstance(item, dict) else None
            if isinstance(name, str) and name.strip():
                out.append({"ingredient": name.strip(), "optional": item.get("optional") is True})
    return out


def lexicon_blocks(d: DishIn, rule: str, lex: Mapping[str, Any]) -> bool:
    """True when any ingredient (optional or not) or the risk note matches the rule's lexicon at all."""
    key = LEXICON_KEY[rule]
    texts = [i["ingredient"] for i in ingredients(d)] + [d.hidden_ingredient_risks or ""]
    return any(key in lx.match_rules(t, lex) | lx.may_contain_rules(t, lex) for t in texts if t.strip())


# ---------------------------------------------------------------- drafting
SYSTEM = (
    "You are a careful food allergen labeller. For each dish, decide whether its usual recipe, as normally made "
    "and served in its place, is safe for a person with this rule:\n{definition}\n"
    "Use the dish name, its place, its ingredient list (items marked optional are common variations) and its "
    "hidden-risk note. Answer `compatible` only when you are confident the usual recipe and its usual sauces, "
    "stocks, pastes and garnishes contain none of it. Answer `not_compatible` when the usual recipe contains it. "
    "Answer `unknown` when it varies, when an optional item or the risk note could add it, or when you are not "
    "sure. A wrong `compatible` can make someone ill; `unknown` is always acceptable.\n"
    'Answer with JSON only: {{"dishes": [{{"id": <id>, "status": "compatible" | "not_compatible" | "unknown", '
    '"reason": <at most 12 words>}}]}}.'
)


def build_messages(rule: str, batch: Sequence[DishIn]) -> Messages:
    if rule not in RULES:
        raise ValueError(f"no LLM labelling for rule {rule!r}; expected one of {RULES}")
    lines = [{"id": i, "dish": d.canonical_name, "place": d.place, "ingredients": ingredients(d),
              "hidden_risks": d.hidden_ingredient_risks or None} for i, d in enumerate(batch, start=1)]
    return [{"role": "system", "content": SYSTEM.format(definition=RULE_DEFINITIONS[rule])},
            {"role": "user", "content": json.dumps({"rule": rule, "dishes": lines}, ensure_ascii=False)}]


def draft(dishes_by_rule: Mapping[str, Sequence[DishIn]], complete: Complete, lex: Mapping[str, Any],
          batch_size: int = 20) -> tuple[list[dict[str, Any]], list[Step]]:
    rows: list[dict[str, Any]] = []
    steps: list[Step] = []
    for rule in RULES:
        dishes = dishes_by_rule.get(rule, [])
        dropped: Counter[str] = Counter()
        blocked = 0
        kept: dict[str, dict[str, Any]] = {}
        for start in range(0, len(dishes), batch_size):
            batch = dishes[start:start + batch_size]
            try:
                answers = complete(build_messages(rule, batch)).get("dishes") or []
            except Exception:  # one failed batch drops its dishes; they stay `unknown`
                dropped["batch_failed"] += len(batch)
                continue
            for a in answers if isinstance(answers, list) else []:
                if not isinstance(a, dict):
                    dropped["not_an_object"] += 1
                    continue
                i, status = a.get("id"), a.get("status")
                if not isinstance(i, int) or not 1 <= i <= len(batch):
                    dropped["unknown_id"] += 1
                    continue
                if status not in STATUSES:
                    dropped["invalid_status"] += 1
                    continue
                d = batch[i - 1]
                if status == "compatible" and lexicon_blocks(d, rule, lex):
                    status, blocked = "unknown", blocked + 1
                prev = kept.get(d.dish_id)
                if prev is not None and CAUTION[prev["status"]] <= CAUTION[status]:
                    continue
                reason = a.get("reason")
                kept[d.dish_id] = {"dish_id": d.dish_id, "rule": rule, "status": status,
                                   "reason": reason.strip()[:200] if isinstance(reason, str) else "",
                                   "meal_role": d.meal_role, "region": d.region, "source": SOURCE,
                                   "label_version": LABEL_VERSION, "model": MODEL, "prompt_version": PROMPT_VERSION}
        out = sorted(kept.values(), key=lambda r: r["dish_id"])
        rows += out
        steps.append(Step(SOURCE, f"dietary_llm_labels_{rule}", len(dishes), len(out),
                          dropped=dict(sorted(dropped.items())),
                          notes={"statuses": dict(sorted(Counter(r["status"] for r in out).items())),
                                 "compatible_blocked_by_lexicon": blocked,
                                 "no_answer": len(dishes) - len(out) - dropped["batch_failed"]}))
    return rows, steps


# ---------------------------------------------------------------- spot check
def sheet_file(rule: str) -> str:
    return f"spot_check_{rule}.csv"


def _population(rule: str, labels: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """The labels a rule's spot check samples from: that rule's `compatible` LLM labels on mains."""
    return [r for r in labels if r.get("rule") == rule and r.get("status") == "compatible"
            and r.get("meal_role") == "main" and r.get("source") == SOURCE]


def stratified_sample(items: Sequence[dict[str, Any]], stratum: str, n: int, seed: int) -> list[dict[str, Any]]:
    """Seeded sample of n items: every stratum at least once (when n allows), the rest proportional to size
    (largest remainder)."""
    strata: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in sorted(items, key=lambda r: r["dish_id"]):
        strata[r[stratum]].append(r)
    n = min(n, len(items))
    if not n:
        return []
    quota = {s: 1 for s in strata} if n >= len(strata) else {s: 0 for s in strata}
    rest = n - sum(quota.values())
    total = len(items)
    for s in strata:
        quota[s] += math.floor(len(strata[s]) * rest / total)
    by_remainder = sorted(strata, key=lambda s: (-(len(strata[s]) * rest / total % 1), s))
    for s in by_remainder[: n - sum(quota.values())]:
        quota[s] += 1
    rng = random.Random(seed)  # noqa: S311 (a reproducible sample, not a secret)
    picked: list[dict[str, Any]] = []
    for s in sorted(strata):
        picked += rng.sample(strata[s], min(quota[s], len(strata[s])))
    return sorted(picked, key=lambda r: r["dish_id"])


def spot_check_rows(rule: str, labels: Sequence[dict[str, Any]], info: Mapping[str, DishIn],
                    n: int = SAMPLE_SIZE, seed: int = SEED) -> list[dict[str, Any]]:
    out = []
    for r in stratified_sample(_population(rule, labels), "region", n, seed):
        d = info.get(r["dish_id"])
        out.append({"rule": rule, "dish_id": r["dish_id"], "canonical_name": d.canonical_name if d else "",
                    "place": d.place if d else "", "region": r["region"],
                    "ingredients": "; ".join(i["ingredient"] + (" (optional)" if i["optional"] else "")
                                             for i in ingredients(d)) if d else "",
                    "hidden_ingredient_risks": (d.hidden_ingredient_risks or "") if d else "",
                    "llm_status": r["status"], "llm_reason": r.get("reason", ""), "verdict": "", "note": ""})
    return out


# ---------------------------------------------------------------- gate
def _valid(labels: Any) -> list[dict[str, Any]]:
    """Well-formed LLM rows for the three rules, one per dish and rule (the most cautious if repeated)."""
    kept: dict[tuple[str, str], dict[str, Any]] = {}
    for r in labels if isinstance(labels, list) else []:
        if not (isinstance(r, dict) and isinstance(r.get("dish_id"), str) and r["dish_id"]
                and r.get("rule") in RULES and r.get("status") in STATUSES and r.get("source") == SOURCE
                and all(isinstance(r.get(c), str) and r[c] for c in ("label_version", "model", "prompt_version"))):
            continue
        k = (r["dish_id"], r["rule"])
        if k not in kept or CAUTION[r["status"]] < CAUTION[kept[k]["status"]]:
            kept[k] = r
    return sorted(kept.values(), key=lambda r: (r["rule"], r["dish_id"]))


def _check_sheet(rule: str, path: Path, labels: Sequence[dict[str, Any]], notes: dict[str, Any]) -> str:
    """The gate for one rule. Returns `approved` or why the rule's `compatible` labels stay `unknown`."""
    if not path.exists():
        return "spot_check_missing"
    with path.open(newline="", encoding="utf-8") as f:
        sheet = list(csv.DictReader(f))
    verdicts = [(r.get("verdict") or "").strip().lower() for r in sheet]
    unmarked = sum(1 for v in verdicts if v not in VERDICTS)
    if not sheet or unmarked:
        notes["unmarked_rows"] = unmarked
        return "spot_check_incomplete"
    population = {r["dish_id"] for r in _population(rule, labels)}
    ids = [(r.get("dish_id") or "").strip() for r in sheet]
    if (len(set(ids)) != len(ids) or any(i not in population for i in ids)
            or any((r.get("rule") or "").strip() != rule for r in sheet)):
        return "spot_check_does_not_match_labels"
    wrong = verdicts.count("wrong")
    notes["spot_check"] = {"checked": len(sheet), "false_compatible": wrong}
    if len(sheet) < SAMPLE_SIZE:
        return "spot_check_too_small"
    if wrong:
        return "spot_check_failed"
    notes["spot_check"].update(
        upper_bound_95=round(upper_bound_95(len(sheet)), 4),
        statement=f"0 of {len(sheet)} sampled mains was a false compatible: this bounds the false-compatible "
                  f"rate below {_bound_text(len(sheet))}")
    return "approved"


def gate(label_dir: Path) -> tuple[list[dict[str, Any]], list[Step]]:
    """Rows to load into raw.dietary_llm_labels, and one report step per rule."""
    path = label_dir / LABELS_FILE
    labels = _valid(json.loads(path.read_text(encoding="utf-8"))) if path.exists() else []
    out: list[dict[str, Any]] = []
    steps: list[Step] = []
    for rule in RULES:
        mine = [r for r in labels if r["rule"] == rule]
        notes: dict[str, Any] = {
            "requirement": f"compatible labels load only after a spot check of {SAMPLE_SIZE} stratified mains "
                           f"finds 0 false compatible; 0 of {SAMPLE_SIZE} bounds the rate below "
                           f"{_bound_text(SAMPLE_SIZE)}"}
        status = "no_labels" if not path.exists() else _check_sheet(rule, label_dir / sheet_file(rule), labels,
                                                                     notes)
        load = ("compatible", "not_compatible") if status == "approved" else ("not_compatible",)
        rows = [{c: r[c] for c in LOAD_COLUMNS} for r in mine if r["status"] in load]
        notes.update(status=status, labels=dict(sorted(Counter(r["status"] for r in mine).items())),
                     compatible_loaded=sum(1 for r in rows if r["status"] == "compatible"))
        out += rows
        steps.append(Step(SOURCE, f"dietary_llm_gate_{rule}", len(mine), len(rows), notes=notes))
    return out, steps


# ---------------------------------------------------------------- command line
CANDIDATES_SQL = """
select x.rule, d.dish_id, d.canonical_name, coalesce(p.display_name, d.region), d.region, d.meal_role,
       c.flavour_grammar, c.hidden_ingredient_risks
  from intermediate.int_dietary_derived x
  join marts.dim_dish d on d.dish_id = x.dish_id
  join staging.stg_catalog__dishes c on c.dish_id = x.dish_id
  left join marts.dim_place p on p.iso2 = d.country_code
 where x.rule = any(%s)
   and x.status = 'unknown' and x.labelled_status = 'unknown'
   -- AC-11-49 [safety]: a relabel_pending dish has no reviewed composition; it waits for its own review (#264)
   and d.source = 'catalog'
   -- a status a definition decides is not the LLM's to fill: no rule covering this one (vegan, vegetarian,
   -- legacy fish) is omit_on_request or compatible (same rule as int_dietary_derived step 4)
   and not exists (
       select 1
         from staging.stg_catalog__dietary y
         join (values ('egg_free', 'vegan'), ('shellfish_free', 'vegan'), ('shellfish_free', 'vegetarian'),
                      ('shellfish_free', 'fish_free')) as i (rule, source_rule) on i.source_rule = y.rule
        where y.dish_id = x.dish_id and i.rule = x.rule and y.status in ('omit_on_request', 'compatible'))
 order by x.rule, d.dish_id
"""


def candidates_from_db(url: str) -> dict[str, list[DishIn]]:
    """Per rule, dishes still `unknown` after catalog labels, ingredient evidence and definitions (last dbt build)."""
    import psycopg

    out: dict[str, list[DishIn]] = {rule: [] for rule in RULES}
    with psycopg.connect(url) as conn:
        for rule, *rest in conn.execute(CANDIDATES_SQL, (list(RULES),)).fetchall():
            out[rule].append(DishIn(*rest))
    return out


def _write_sheet(path: Path, rows: list[dict[str, Any]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=SHEET_COLUMNS)
        w.writeheader()
        w.writerows(rows)


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m flavor_pipeline.label", description=__doc__.split("\n")[0])
    p.add_argument("cmd", choices=["draft", "status"])
    p.add_argument("--external-dir", type=Path, default=None, help="default: the pipeline config's external dir")
    p.add_argument("--database-url", default=None, help="default: DATABASE_URL")
    p.add_argument("--owner-approved", action="store_true",
                   help="draft only: the owner confirms this one-time run (it calls the paid DeepSeek API)")
    args = p.parse_args(argv)
    if args.cmd == "draft" and not args.owner_approved:
        raise SystemExit("draft calls the paid DeepSeek API once for every unlabelled dish: only the owner runs it, "
                         "with --owner-approved")
    if args.external_dir is None:
        from flavor_pipeline.config import load_config
        args.external_dir = load_config().external_dir
    d = args.external_dir / LABEL_DIR
    if args.cmd == "status":
        _, steps = gate(d)
        print(json.dumps([{"rule": s.step.removeprefix("dietary_llm_gate_"), "rows_in": s.rows_in,
                           "rows_out": s.rows_out, **s.notes} for s in steps], indent=2))
        return 0
    if (d / LABELS_FILE).exists():
        raise SystemExit(f"{d / LABELS_FILE}: labels already exist; the draft runs once (delete the folder to redo)")
    api_key = os.environ.get(API_KEY_VAR)
    if not api_key:
        raise SystemExit(f"{API_KEY_VAR} is not set")
    if args.database_url is None:
        from flavor_pipeline.database import resolve_database_url
        args.database_url = resolve_database_url()
    dishes = candidates_from_db(args.database_url)
    rows, steps = draft(dishes, deepseek(api_key), lx.load_lexicon())
    d.mkdir(parents=True, exist_ok=True)
    (d / LABELS_FILE).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    info = {x.dish_id: x for ds in dishes.values() for x in ds}
    for rule in RULES:
        _write_sheet(d / sheet_file(rule), spot_check_rows(rule, rows, info))
    for s in steps:
        print(f"{utc_now()}: {s.step}: {s.rows_out} labels for {s.rows_in} dishes {s.notes} {s.dropped}")
    print(f"mark every row of {d}/spot_check_<rule>.csv `ok` or `wrong` (wrong = the dish does contain it)")
    return 0
