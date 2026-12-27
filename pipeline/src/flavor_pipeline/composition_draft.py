"""Spot check of the draft composition of the relabel_pending dishes, and its gate (#264, AC-11-55, AC-11-56 [safety]).

The draft composition is the delivered relabel grammar of each relabel_pending dish after the expansion rules of
`data/seed/draft_expansion_rules.json` (dbt `intermediate.int_composition_draft`, macro draft_expand, AC-11-55); its
draft ingredient and dietary rows are built by the same macros as the catalog rows. Nothing here calls an LLM.

Label-composition check (AC-11-51 on the draft, `label_warn`): the lexicon terms a dish's description texts
(variant_label, the `<variant>` part of its id, version_note) name, after the same expansion rules, that no expanded
draft ingredient names. A dish it lists is "flagged": never sampled, never approved by a sheet-wide pass, approved
only by a per-dish owner `ok` on its current draft.

1. `python -m flavor_pipeline.composition_draft sheet` (needs DATABASE_URL, after `dbt build`) writes, into the
   git-ignored `data/external/composition_draft/`:
   - `spot_check_composition.csv`, one row per dish, `picked_as` naming its group:
     sheet 1 (no owner review file in the folder): (1) `common`: the pending commons (the relabel_pending row that
     is its concept's delivered is_common_version, when the concept has a catalog row), always, flagged or not;
     (2) `sample`: SAMPLE_SIZE dishes sampled (`sample_rows`, seeded, weighted to ASIAN_REGIONS, up to FAMOUS_MAX of
     the most popular pending US, French and Italian dishes) only from the unflagged, non-common pending dishes.
     Next sheet (the owner review file REVIEW_FILE is in the folder): (1) the commons without a matching approval;
     (2) the sample, drawn as above and also leaving out approved dishes and group (3); (3) `changed_draft` (a
     reviewed dish whose draft changed since), `wrong_fixed` (a dish of a `wrong` row) and `flagged` (a flagged
     pending dish without an approval). Preamble lines (counts, then the hidden forms per rule) come first.
   - `drafts.csv`: every pending dish's current draft and its flags, so the gate can run without a database.
   The command prints counts only.
2. `gate(draft_dir, database_url=None)`, called by `flavor-pipeline run` / `stage`; with a database it re-runs the
   label-composition check on the current drafts. It writes approval rows (APPROVAL_COLUMNS) of two kinds:
   - `owner_review`: per dish, from the owner review file (git-ignored path, `#` comment lines, columns dish_id,
     draft_sha256, verdict, note, one row per dish, 64 lowercase hex, ok|wrong; else the whole file is refused) and,
     on a next sheet, from the sheet's per-dish rows (group (3) and flagged commons): a row with `ok` whose hash
     equals the dish's current draft_sha256 exactly approves that dish if it is pending with a known structure and a
     country. review_id = the file's sha256.
   - `sheet`: when the sheet is complete (every row ok or wrong), holds every required row and at least
     min(SAMPLE_SIZE, pool) sampled rows, every row's draft_sha256 still equals the draft and zero rows are `wrong`:
     every unflagged pending dish with a known structure and a country that the sheet does not decide per dish.
   The rows go to the staging file `composition_draft_approvals.csv` -> raw.composition_draft_approvals (append-only,
   key dish_id + review_id); dbt switches a dish only while its approval still matches its current draft
   (stg_catalog__dishes).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import random
import re
import shutil
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any

from flavor_pipeline import lexicon as lx
from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.normalize import norm
from flavor_pipeline.quality import Step

SOURCE = "composition_draft"
DRAFT_DIR = "composition_draft"
SHEET_FILE = "spot_check_composition.csv"
DRAFTS_FILE = "drafts.csv"
# the owner's saved review of the 83-row sheet of 2026-12-27 (AC-11-56 Owner review); git-ignored, never committed
REVIEW_FILE = "spot_check_composition_owner_reviewed_2026-12-27.csv"
EXPANSION_RULES_PATH = REPO_ROOT / "data" / "seed" / "draft_expansion_rules.json"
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
KIND_SHEET, KIND_OWNER = "sheet", "owner_review"
APPROVAL_COLUMNS_V1 = ["dish_id", "label_version", "draft_sha256", "sheet_sha256", "approved_at"]
APPROVAL_COLUMNS = [*APPROVAL_COLUMNS_V1, "approval_kind", "review_id"]
REVIEW_COLUMNS = ("dish_id", "draft_sha256", "verdict", "note")
GROUP_COMMON, GROUP_SAMPLE = "common", "sample"
GROUP_CHANGED, GROUP_WRONG, GROUP_FLAGGED = "changed_draft", "wrong_fixed", "flagged"
PER_DISH_GROUPS = (GROUP_CHANGED, GROUP_WRONG, GROUP_FLAGGED)
DRAFTS_COLUMNS = ["dish_id", "label_version", "draft_sha256", "is_structure_known", "country_code", "country_source",
                  "is_common", "flagged", "owner_approved", "required"]
HEX64 = re.compile(r"[0-9a-f]{64}")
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

ExpansionRules = tuple[tuple[str, tuple[str, ...]], ...]


# ---------------------------------------------------------------- expansion rules (AC-11-55)

def load_expansion_rules(path: Path = EXPANSION_RULES_PATH) -> ExpansionRules:
    """The rules of `data/seed/draft_expansion_rules.json` as ((trigger, adds), ...). Raises ValueError unless every
    entry has a non-blank `trigger` and a non-empty `adds` list of non-blank names, one entry per trigger."""
    return _load_rules(Path(path))


@cache
def _load_rules(path: Path) -> ExpansionRules:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise ValueError(f"expansion rules file {path}: {e}") from e
    entries = data.get("rules") if isinstance(data, dict) else data
    if not isinstance(entries, list) or not entries:
        raise ValueError(f"{path.name}: `rules` must be a non-empty list")
    out, seen = [], set()
    for i, e in enumerate(entries):
        trigger = e.get("trigger") if isinstance(e, dict) else None
        adds = e.get("adds") if isinstance(e, dict) else None
        if not isinstance(trigger, str) or not norm(trigger):
            raise ValueError(f"{path.name}: rule {i} has no trigger")
        if not isinstance(adds, list) or not adds or not all(isinstance(a, str) and a.strip() for a in adds):
            raise ValueError(f"{path.name}: rule {trigger!r} needs a non-empty `adds` list of ingredient names")
        if norm(trigger) in seen:
            raise ValueError(f"{path.name}: trigger {trigger!r} appears twice")
        seen.add(norm(trigger))
        out.append((trigger, tuple(adds)))
    return tuple(out)


def expand_texts(texts: Sequence[str | None], rules: ExpansionRules) -> list[str]:
    """The texts plus every ingredient an expansion rule adds for a trigger they name (whole words, plurals)."""
    out = [t or "" for t in texts]
    for text in list(out):
        t = norm(text)
        if not t:
            continue
        for trigger, adds in rules:
            if lx._found(t, (trigger,), ()):
                out.extend(adds)
    return out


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
               lex: dict, rules: ExpansionRules | None = None) -> list[str]:
    """AC-11-51 on a pending dish against its expanded draft composition (AC-11-56): lexicon terms its
    variant_label, the `<variant>` part of its id or its version_note name, after the expansion rules (AC-11-55),
    that no expanded draft ingredient names (terms compared strictly)."""
    rules = load_expansion_rules() if rules is None else rules
    texts = (variant_label, dish_id.split("/", 1)[1] if "/" in dish_id else "", version_note)
    named: set[str] = set()
    for text in expand_texts(texts, rules):
        named |= _terms_found(text, lex)
    have: set[str] = set()
    for ing in expand_texts(list(ingredients), rules):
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


# ---------------------------------------------------------------- the state of the pending drafts

@dataclass
class State:
    """The pending dishes' current drafts (from the database, or from drafts.csv without one)."""
    dishes: list[dict[str, Any]]  # dish_id, label_version, draft_sha256, is_structure_known, country_ok, is_common
    flagged: dict[str, list[str]]  # dish_id -> label_warn terms (flagged dishes only)
    owner_approved: set[str] = field(default_factory=set)  # a matching owner_review approval is already loaded
    ingredients: dict[str, list[tuple]] = field(default_factory=dict)
    statuses: dict[str, dict[str, str]] = field(default_factory=dict)
    from_database: bool = False

    @property
    def by_id(self) -> dict[str, dict[str, Any]]:
        return {d["dish_id"]: d for d in self.dishes}

    def eligible(self, dish_id: str) -> bool:
        d = self.by_id.get(dish_id)
        return bool(d and d["is_structure_known"] and d["country_ok"])


def _country_ok(d: dict[str, Any]) -> bool:
    return bool((d.get("country_code") or "").strip()) or d.get("country_source") == "shared"


def _db_rules(conn) -> ExpansionRules:
    if conn.execute("select to_regclass('raw.draft_expansion_rules')").fetchone()[0] is None:
        return load_expansion_rules()
    return tuple((t, tuple(a)) for t, a in conn.execute(
        "select trigger, adds from raw.draft_expansion_rules order by trigger"))


def state_from_connection(conn, lex: dict | None = None) -> State:
    """The pending dishes, their drafts and the label-composition check on them (AC-11-56)."""
    lex = lex or lx.load_lexicon()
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
    rules = _db_rules(conn)
    current = {d["dish_id"]: (d["label_version"], d["draft_sha256"]) for d in dishes}
    owner_approved = {dish_id for dish_id, lv, h in conn.execute(
        "select dish_id, label_version, draft_sha256 from raw.composition_draft_approvals "
        "where approval_kind = %s", (KIND_OWNER,)) if current.get(dish_id) == (lv, h)}
    flagged: dict[str, list[str]] = {}
    for d in dishes:
        d["is_common"] = bool(d["is_common_version"] and d["concept_has_catalog"])
        d["country_ok"] = _country_ok(d)
        d["is_structure_known"] = bool(d["is_structure_known"])
        names = [i[1] for i in ingredients.get(d["dish_id"], [])]
        warn = label_warn(d["variant_label"], d["dish_id"], d["version_note"], names, lex, rules)
        if warn:
            flagged[d["dish_id"]] = warn
    return State(dishes, flagged, owner_approved, ingredients, statuses, from_database=True)


def state_from_db(url: str) -> State:
    import psycopg

    with psycopg.connect(url) as conn:
        return state_from_connection(conn)


def _state_from_drafts_file(path: Path) -> State | None:
    if not path.exists():
        return None
    with path.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    dishes = [{"dish_id": r["dish_id"], "label_version": r["label_version"], "draft_sha256": r["draft_sha256"],
               "is_structure_known": r.get("is_structure_known") == "True", "country_ok": _country_ok(r),
               "is_common": r.get("is_common") == "True"} for r in rows]
    flagged = {r["dish_id"]: ["(flagged when the sheet was written)"] for r in rows if r.get("flagged") == "True"}
    approved = {r["dish_id"] for r in rows if r.get("owner_approved") == "True"}
    return State(dishes, flagged, approved)


def _snapshot_hashes(path: Path) -> dict[str, tuple[str, str]]:
    """dish_id -> (label_version, draft_sha256) saved in drafts.csv when the sheet was written (empty without it)."""
    if not path.exists():
        return {}
    with path.open(newline="", encoding="utf-8") as f:
        return {r["dish_id"]: (r["label_version"], r["draft_sha256"]) for r in csv.DictReader(f)}


def flagged_pending_count(conn) -> int | None:
    """AC-11-56 Report: pending dishes the label-composition check lists (None before the draft models exist)."""
    if conn.execute("select to_regclass('intermediate.int_composition_draft')").fetchone()[0] is None:
        return None
    return len(state_from_connection(conn).flagged)


# ---------------------------------------------------------------- the owner review file

@dataclass
class Review:
    path: Path
    sha256: str = ""
    rows: dict[str, tuple[str, str]] = field(default_factory=dict)  # dish_id -> (draft_sha256, verdict)
    refused: str | None = None


def _git_would_track(path: Path) -> bool:
    """True when the path is inside a git work tree and git does not ignore it (it could be committed)."""
    parent = path.parent
    git = shutil.which("git") or "git"
    inside = subprocess.run([git, "-C", str(parent), "rev-parse", "--is-inside-work-tree"], check=False,  # noqa: S603
                            capture_output=True, text=True)
    if inside.returncode != 0 or inside.stdout.strip() != "true":
        return False
    ignored = subprocess.run([git, "-C", str(parent), "check-ignore", "-q", str(path)], check=False,  # noqa: S603
                             capture_output=True)
    return ignored.returncode != 0


def read_review(path: Path, *, check_git: bool = True) -> Review:
    """The owner's review file (AC-11-56 Owner review). Refused (no row used) unless git ignores its path, lines
    starting with `#` aside its header has dish_id, draft_sha256, verdict and note, one row per dish_id, every hash
    64 lowercase hex and every verdict ok or wrong. review id = the file's sha256."""
    rv = Review(Path(path))
    data = rv.path.read_bytes()
    rv.sha256 = hashlib.sha256(data).hexdigest()
    if check_git:
        try:
            tracked = _git_would_track(rv.path)
        except OSError:  # no git binary: cannot tell whether git ignores the path, so fail closed
            rv.refused = "refused: git is not available to check that the review file's path is git-ignored"
            return rv
        if tracked:
            rv.refused = "refused: the review file is at a path git does not ignore (it would be committed)"
            return rv
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        rv.refused = "refused: the review file is not UTF-8 text (save it as UTF-8 CSV)"
        return rv
    lines = [ln for ln in text.splitlines(keepends=True) if not ln.lstrip().startswith("#")]
    reader = csv.DictReader(io.StringIO("".join(lines)))
    missing = [c for c in REVIEW_COLUMNS if c not in (reader.fieldnames or [])]
    if missing:
        rv.refused = f"refused: the review file lacks the column(s) {', '.join(missing)}"
        return rv
    rows: dict[str, tuple[str, str]] = {}
    for r in reader:
        dish_id = (r.get("dish_id") or "").strip()
        h = r.get("draft_sha256") or ""
        verdict = (r.get("verdict") or "").strip()
        if not dish_id or dish_id in rows:
            rv.refused = "refused: the review file needs exactly one row per dish_id"
            return rv
        if not HEX64.fullmatch(h):
            rv.refused = "refused: a draft_sha256 is not 64 lowercase hex characters"
            return rv
        if verdict not in VERDICTS:
            rv.refused = "refused: a verdict is not `ok` or `wrong`"
            return rv
        rows[dish_id] = (h, verdict)
    rv.rows = rows
    return rv


def _review_in(draft_dir: Path) -> Review | None:
    p = Path(draft_dir) / REVIEW_FILE
    return read_review(p) if p.exists() else None


def _owner_ok(st: State, dish_id: str, h: str, verdict: str) -> bool:
    """A per-dish approval: `ok` on exactly the current draft_sha256 of a pending dish that can switch."""
    d = st.by_id.get(dish_id)
    return verdict == "ok" and d is not None and h == d["draft_sha256"] and st.eligible(dish_id)


# ---------------------------------------------------------------- groups of a sheet

@dataclass
class Groups:
    commons: set[str]
    pool: list[str]  # dish ids the sample is drawn from
    changed: set[str]
    wrong: set[str]
    flagged: set[str]  # group (3) flagged: flagged pending dishes, not commons, without an approval
    approved: set[str]  # approved per dish: a loaded owner_review row or an `ok` in the review file on this draft

    @property
    def per_dish(self) -> set[str]:
        return self.changed | self.wrong | self.flagged

    def required(self) -> set[str]:
        return self.commons | self.per_dish


def groups(st: State, review: Review | None) -> Groups:
    """The groups of AC-11-56: sheet 1 without a review, the next sheet with one."""
    by_id = st.by_id
    approved = set(st.owner_approved)
    changed: set[str] = set()
    wrong: set[str] = set()
    if review is not None and review.refused is None:
        for dish_id, (h, verdict) in review.rows.items():
            if dish_id not in by_id:
                continue
            if _owner_ok(st, dish_id, h, verdict):
                approved.add(dish_id)
            elif verdict == "wrong":
                wrong.add(dish_id)
            elif h != by_id[dish_id]["draft_sha256"]:
                changed.add(dish_id)
    commons = {d["dish_id"] for d in st.dishes if d["is_common"]} - approved
    flagged = set()
    if review is not None:
        flagged = {i for i in st.flagged if i in by_id and not by_id[i]["is_common"]} - approved
    changed -= approved
    wrong -= approved
    leave_out = commons | approved | changed | wrong | flagged | set(st.flagged)
    pool = [d["dish_id"] for d in st.dishes if d["dish_id"] not in leave_out and not d["is_common"]]
    return Groups(commons, pool, changed, wrong, flagged, approved)


# ---------------------------------------------------------------- the sheet

def write_sheet(url: str, draft_dir: Path, seed: int = DEFAULT_SEED) -> Path:
    """Write the spot-check sheet and the drafts file into draft_dir; return the sheet path."""
    path, _ = _write_sheet(url, Path(draft_dir), seed)
    return path


def _write_sheet(url: str, draft_dir: Path, seed: int) -> tuple[Path, dict[str, Any]]:
    lex = lx.load_lexicon()
    st = state_from_db(url)
    review = _review_in(draft_dir)
    if review is not None and review.refused:
        raise ValueError(f"{REVIEW_FILE}: {review.refused}")
    g = groups(st, review)
    by_id = st.by_id
    pool = [{"dish_id": i, "region": by_id[i]["region"], "pop_global": by_id[i]["pop_global"]} for i in g.pool]
    sampled = {c["dish_id"] for c in sample_rows(pool, SAMPLE_SIZE, seed)}
    asian_in_pool = sum(1 for c in pool if c["region"] in ASIAN_REGIONS)

    def picked_as(dish_id: str) -> str:
        return "; ".join(k for k, ok in ((GROUP_COMMON, dish_id in g.commons), (GROUP_SAMPLE, dish_id in sampled),
                                         (GROUP_CHANGED, dish_id in g.changed), (GROUP_WRONG, dish_id in g.wrong),
                                         (GROUP_FLAGGED, dish_id in g.flagged)) if ok)

    chosen = [d for d in st.dishes if d["dish_id"] in g.required() | sampled]
    rows = []
    for d in chosen:
        ing = st.ingredients.get(d["dish_id"], [])
        rows.append({
            "dish_id": d["dish_id"], "picked_as": picked_as(d["dish_id"]), "canonical_name": d["canonical_name"],
            "variant_label": d["variant_label"] or "", "version_note": d["version_note"] or "",
            "country_code": d["country_code"] or "", "region": d["region"] or "", "meal_role": d["meal_role"] or "",
            "draft_ingredients": " | ".join(f"{t}: {i}" + (" (optional)" if o else "") for t, i, o in ing),
            "hidden_found": "; ".join(hidden_found([i[1] for i in ing], lex)),
            "label_warn": "; ".join(st.flagged.get(d["dish_id"], [])),
            **{rule: st.statuses.get(d["dish_id"], {}).get(rule, "") for rule in RULES},
            "draft_sha256": d["draft_sha256"], "verdict": "", "note": "",
        })
    n_flagged = len(st.flagged)
    pre = [
        "# Spot check of the draft composition (issue #264, AC-11-56). Mark every row's verdict `ok` or `wrong`.",
        "# wrong = the dish as commonly made contains an ingredient of one of the 13 rules (a term or a hidden form)",
        "# that its draft does not show, or its label or version_note names an ingredient its draft lacks.",
    ]
    if review is None:
        pre += [
            f"# {n_flagged} pending dishes are flagged by the label-composition check: they are excluded from this "
            "sheet's switch and stay hidden until a per-dish owner ok on their current draft.",
            f"# seed {seed}; {len(rows)} rows: {len(g.commons)} pending commons and {len(sampled)} sampled from "
            f"{len(pool)} unflagged pending dishes; {len(st.dishes)} pending dishes in all.",
        ]
    else:
        pre += [
            "# Next sheet: rows picked as changed_draft, wrong_fixed or flagged, and flagged commons, are decided per "
            "dish (an ok approves that dish); the sheet-wide pass (zero wrong) decides only the unflagged group.",
            f"# Approved by the owner review: {len(g.approved)}; flagged pending dishes: {n_flagged} "
            "(excluded from the sheet-wide switch).",
            f"# Groups: common {len(g.commons)}, sample {len(sampled)}, changed_draft {len(g.changed)}, "
            f"wrong_fixed {len(g.wrong)}, flagged {len(g.flagged)}; seed {seed}; {len(st.dishes)} pending dishes.",
        ]
    pre += ["# Hidden forms to ask about for every row, per rule:",
            *(f"# {rule}: " + ", ".join(lex["rules"][key]["hidden_forms"]) for rule, key in RULES.items())]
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
    required = g.required()
    with (draft_dir / DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        dw = csv.DictWriter(f, fieldnames=DRAFTS_COLUMNS, lineterminator="\n")
        dw.writeheader()
        for d in st.dishes:
            dw.writerow({"dish_id": d["dish_id"], "label_version": d["label_version"],
                         "draft_sha256": d["draft_sha256"], "is_structure_known": str(d["is_structure_known"]),
                         "country_code": d["country_code"] or "", "country_source": d["country_source"] or "",
                         "is_common": str(d["is_common"]), "flagged": str(d["dish_id"] in st.flagged),
                         "owner_approved": str(d["dish_id"] in st.owner_approved),
                         "required": str(d["dish_id"] in required)})
    counts = {"pending": len(st.dishes), "sheet_rows": len(rows), "commons": len(g.commons), "flagged": n_flagged,
              "sampled": len(sampled), "changed_draft": len(g.changed), "wrong_fixed": len(g.wrong),
              "flagged_rows": len(g.flagged), "owner_approved": len(g.approved), "next_sheet": review is not None,
              "structure_unknown": sum(1 for d in st.dishes if not d["is_structure_known"]),
              "without_country": sum(1 for d in st.dishes if not d["country_ok"])}
    return sheet, counts


def read_sheet(path: Path) -> list[dict[str, str]]:
    """The sheet's rows, skipping the preamble lines before the header (the first line starting with `dish_id,`)."""
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    idx = next((i for i, ln in enumerate(lines) if ln.startswith("dish_id,")), None)
    if idx is None:
        return []
    return list(csv.DictReader(io.StringIO("".join(lines[idx:]))))


# ---------------------------------------------------------------- the gate

def _row(d: dict[str, Any], kind: str, review_id: str, approved_at: str) -> dict[str, Any]:
    return {"dish_id": d["dish_id"], "label_version": d["label_version"], "draft_sha256": d["draft_sha256"],
            "sheet_sha256": review_id, "approved_at": approved_at, "approval_kind": kind, "review_id": review_id}


def gate(draft_dir: Path, database_url: str | None = None) -> tuple[list[dict[str, Any]], Step]:
    """Approval rows for raw.composition_draft_approvals (AC-11-56): `owner_review` rows per dish from the owner
    review file and the per-dish rows of a next sheet; `sheet` rows for the unflagged pending dishes after a
    complete, unchanged sheet with zero `wrong`. With `database_url` the drafts and the label-composition check are
    read and run on the current database; without it, from drafts.csv of the last `sheet` command."""
    draft_dir = Path(draft_dir)
    sheet_path = draft_dir / SHEET_FILE
    notes: dict[str, Any] = {}
    st: State | None = None
    if database_url and (sheet_path.exists() or (draft_dir / REVIEW_FILE).exists()):
        import psycopg

        try:
            st = state_from_db(database_url)
        except psycopg.Error as e:  # e.g. no draft models yet: the drafts file of the last `sheet` command
            notes["database_unavailable"] = type(e).__name__
    if st is None:
        st = _state_from_drafts_file(draft_dir / DRAFTS_FILE)
    rows: list[dict[str, Any]] = []

    def result(status: str) -> tuple[list[dict[str, Any]], Step]:
        notes["status"] = status
        unique: dict[tuple[str, str], dict[str, Any]] = {}
        for r in rows:
            unique.setdefault((r["dish_id"], r["review_id"]), r)
        out = list(unique.values())
        return out, Step(SOURCE, "composition_draft_gate", len(st.dishes) if st else 0, len(out), notes=notes)

    if st is None:
        return result("no_drafts")
    notes["not_approved_flagged"] = len(st.flagged)
    approved_at = datetime.now(UTC).isoformat(timespec="seconds")
    by_id = st.by_id

    # ---- the owner review file: per-dish approvals
    review = _review_in(draft_dir)
    if review is not None:
        if review.refused:
            notes["owner_review"] = {"status": "refused", "reason": review.refused, "refused_rows": len(review.rows)}
        else:
            counts = {"approved": 0, "changed_since_review": 0, "wrong": 0, "not_eligible": 0, "refused": 0}
            for dish_id, (h, verdict) in sorted(review.rows.items()):
                d = by_id.get(dish_id)
                if verdict == "wrong":
                    counts["wrong"] += 1
                elif d is not None and h != d["draft_sha256"]:
                    counts["changed_since_review"] += 1
                elif _owner_ok(st, dish_id, h, verdict):
                    counts["approved"] += 1
                    rows.append(_row(d, KIND_OWNER, review.sha256, approved_at))  # type: ignore[arg-type]
                else:
                    counts["not_eligible"] += 1
            notes["owner_review"] = {"status": "read", "review_id": review.sha256, **counts}

    # ---- the sheet
    if not sheet_path.exists():
        return result("spot_check_missing" if review is None else "owner_review_only")
    sheet = read_sheet(sheet_path)
    sheet_sha = hashlib.sha256(sheet_path.read_bytes()).hexdigest()
    verdicts = {r.get("dish_id", ""): (r.get("verdict") or "").strip().lower() for r in sheet}
    g = groups(st, review)
    # next sheet: group (3) and flagged commons are decided per dish, with this sheet as the review file
    per_dish: set[str] = set()
    if review is not None:
        per_dish = {r.get("dish_id", "") for r in sheet
                    if any(k in (r.get("picked_as") or "") for k in PER_DISH_GROUPS)} | g.per_dish
        per_dish |= {i for i in verdicts if i in st.flagged}
        for r in sheet:
            dish_id = r.get("dish_id", "")
            if dish_id in per_dish and _owner_ok(st, dish_id, r.get("draft_sha256") or "", verdicts[dish_id]):
                rows.append(_row(by_id[dish_id], KIND_OWNER, sheet_sha, approved_at))
        notes["sheet_per_dish"] = {"rows": len(per_dish & set(verdicts)),
                                   "approved": sum(1 for r in rows if r["review_id"] == sheet_sha)}

    # ---- the sheet-wide pass (the unflagged group)
    ids = [r.get("dish_id", "") for r in sheet]
    if not sheet or any(v not in VERDICTS for v in verdicts.values()):
        notes["unmarked_rows"] = sum(1 for v in verdicts.values() if v not in VERDICTS)
        return result("spot_check_incomplete")
    if len(set(ids)) != len(ids) or any(
            i not in by_id or (r.get("draft_sha256") or "") != by_id[i]["draft_sha256"] for i, r in zip(
                ids, sheet, strict=True)):
        return result("spot_check_does_not_match_drafts")
    required = g.required()
    # only rows still in the unflagged pool count as sampled (a row the re-check flags since was not a check of it)
    pool = set(g.pool)
    n_sampled = sum(1 for i in ids if i in pool and i not in per_dish)
    if not required <= set(ids) or n_sampled < min(SAMPLE_SIZE, len(g.pool)):
        notes["required_missing"] = len(required - set(ids))
        notes["sampled_rows"] = n_sampled
        return result("spot_check_missing_required_rows")
    wrong = sum(1 for v in verdicts.values() if v == "wrong")
    notes["spot_check"] = {"checked": len(sheet), "sampled": n_sampled, "wrong": wrong,
                           "upper_bound_95": round(1 - 0.05 ** (1 / n_sampled), 4) if n_sampled and not wrong
                           else None}
    if wrong:
        return result("spot_check_failed")
    # a dish passes through the sheet only on the draft it had when the sheet was written (drafts.csv): a draft
    # changed since, or a dish not in the snapshot, was covered by no sheet and waits for the next one
    snapshot = _snapshot_hashes(draft_dir / DRAFTS_FILE)
    structure_unknown = no_country = changed_since_sheet = 0
    for d in st.dishes:
        if d["dish_id"] in st.flagged or d["dish_id"] in per_dish:
            continue
        if snapshot.get(d["dish_id"]) != (d["label_version"], d["draft_sha256"]):
            changed_since_sheet += 1
            continue
        if not d["is_structure_known"]:
            structure_unknown += 1
            continue
        if not d["country_ok"]:
            no_country += 1
            continue
        rows.append(_row(d, KIND_SHEET, sheet_sha, approved_at))
    notes.update(not_approved_structure_unknown=structure_unknown, not_approved_without_country=no_country,
                 not_approved_changed_since_sheet=changed_since_sheet)
    return result("approved")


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
        _, step = gate(d, database_url=args.database_url)
        print(f"gate: {step.notes.get('status')}; pending drafts {step.rows_in}; approvals {step.rows_out}; "
              f"flagged {step.notes.get('not_approved_flagged', 0)}")
        own = step.notes.get("owner_review")
        if own:
            print("owner review: " + ", ".join(f"{k} {v}" for k, v in own.items() if k != "review_id"))
            if own.get("status") == "refused":
                print(f"{REVIEW_FILE}: {own.get('reason')}", file=sys.stderr)
                return 1
        return 0
    from flavor_pipeline.database import resolve_database_url

    _, c = _write_sheet(args.database_url or resolve_database_url(), d, args.seed)
    kind = "next sheet" if c["next_sheet"] else "sheet 1"
    print(f"{kind} written to {DRAFT_DIR}/{SHEET_FILE} under the external dir: {c['sheet_rows']} rows "
          f"({c['commons']} pending commons, {c['sampled']} sampled, {c['changed_draft']} changed drafts, "
          f"{c['wrong_fixed']} wrong rows fixed, {c['flagged_rows']} flagged) of {c['pending']} relabel_pending "
          f"dishes; {c['flagged']} flagged by the label-composition check; {c['owner_approved']} approved by the "
          "owner review")
    print(f"never switch: {c['structure_unknown']} with no known structure, {c['without_country']} without "
          "a country; mark every row ok or wrong, then run `flavor-pipeline run` (or `stage`) and `load`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
