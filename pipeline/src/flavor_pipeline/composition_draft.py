"""Spot check of the draft composition of the relabel_pending dishes, and its gate (#264, AC-11-55, AC-11-56 [safety]).

The draft composition is the delivered relabel grammar of each relabel_pending dish, less the reviewed ingredient
removals of `data/seed/dietary/relabel_ingredient_removals.csv` (dbt seed, applied in stg_relabel__dishes, AC-11-112,
#428), after the expansion rules of
`data/seed/draft_expansion_rules.json` (`item` and `description` rules) and the hidden-form step (dbt
`intermediate.int_composition_draft`, macro draft_expand, AC-11-55); its draft ingredient and dietary rows are built
by the same macros as the catalog rows. Nothing here calls an LLM.

Label-composition check (AC-11-51 on the draft, `label_warn`): the lexicon terms a dish's description texts
(canonical name, variant_label, the `<variant>` part of its id, version_note) name, after the `item` expansion rules,
that no expanded draft ingredient names. A dish it lists is "flagged": never sampled, never approved by a sheet-wide
pass, approved only by a per-dish owner `ok` on its current draft.

1. `python -m flavor_pipeline.composition_draft sheet` (needs DATABASE_URL, after `dbt build`) writes, into the
   git-ignored `data/external/composition_draft/`:
   - `spot_check_composition.csv`, one row per dish, `picked_as` naming its group:
     sheet 1 (no owner review file in the folder): (1) `common`: the pending commons (the relabel_pending row that
     is its concept's delivered is_common_version, when the concept has a catalog row), always, flagged or not;
     (2) `sample`: SAMPLE_SIZE dishes sampled (`sample_rows`, seeded, weighted to ASIAN_REGIONS, up to FAMOUS_MAX of
     the most popular pending US, French and Italian dishes) only from the unflagged, non-common pending dishes.
     Next sheet (any owner review file REVIEW_GLOB is in the folder): only dishes without a matching approval:
     (1) the commons; (2) the sample, drawn as above and also leaving out approved dishes and group (3); (3)
     `changed_draft` (a reviewed dish whose draft changed since), `wrong_fixed` (a dish of a `wrong` row, whatever its
     hash) and `flagged` (a flagged pending dish). On every sheet also `removed_add` (#335, AC-11-77): a pending
     dish whose `removed_by_rule` (AC-11-76: an ingredient an exception, a `retired_adds` name or a corrected name
     kept out of its draft, or an ingredient removal of AC-11-112, #428) is not blank. The sheet holds the uncapped
     groups (commons, `changed_draft`, `wrong_fixed`) and the sample, never cut, then the capped groups in the free
     slots up to `--max-rows` (SHEET_MAX_ROWS, 10): `removed_add`, then `flagged`, each in the capped order
     (`capped_order`, #373). Rows: `removed_add`, then `flagged`, then the rest. Preamble lines (counts, both kinds
     of `wrong`, the hidden forms per rule) come first.
   - `drafts.csv`: every pending dish's current draft, its flags and its `removed_by_rule`: the sheet's snapshot
     (AC-11-56 Fail). The gate never decides from it without a database (AC-11-104).
   The command prints counts only. `status` prints the gate's counts and the waiting counts of AC-11-77.
2. `gate(draft_dir, database_url=None)`, called by `flavor-pipeline run` / `stage`; it reads the current drafts from
   the database and re-runs the label-composition check on them. [safety] Without the database state (no URL, or the
   draft read failed) and with a sheet or review file in the folder it approves nothing (status DATABASE_REQUIRED,
   or DRAFT_NOT_BUILT when a draft model or one of its columns is not built yet, #420, AC-11-104); the verdict rows
   are still staged. With a database it writes approval rows (APPROVAL_COLUMNS) of
   two kinds:
   - `owner_review`, per dish (the one per-dish rule, #355): every owner review file (git-ignored path, `#` comment
     lines, columns dish_id, draft_sha256, verdict, note, one row per dish, 64 lowercase hex, ok|wrong; else that
     file is refused) and the marked current sheet: an `ok` row whose hash equals the dish's current draft_sha256
     exactly, and that no file marks `wrong` on that hash, approves that dish if it is pending with a known structure
     and a country, whatever its group and whether or not the sheet-wide pass passes. review_id = the file's sha256.
     A removal dish (AC-11-77) is approved only when the marked row showed its current `removed_by_rule` exactly.
   - `sheet`: when the sheet is complete (every row ok or wrong), holds every row of the uncapped groups and at
     least min(SAMPLE_SIZE, pool) sampled rows, every row's draft_sha256 still equals the draft and zero rows are
     `wrong`: every pending dish not on the sheet that is neither flagged nor a removal dish, with a known structure
     and a country (an `owner_review` row wins under the same key).
   The rows go to the staging file `composition_draft_approvals.csv` -> raw.composition_draft_approvals (append-only,
   key dish_id + review_id); dbt switches a dish only while its approval still matches its current draft
   (stg_catalog__dishes).
3. The owner's verdicts in the database (#334, AC-11-67, AC-11-68): the gate also stages every marked row (`ok` or
   `wrong`) of every readable review file and of the marked current sheet to `composition_owner_reviews.csv`
   (VERDICT_COLUMNS) -> raw.composition_owner_reviews (append-only, key dish_id + review_id, loaded before the
   approvals). A `wrong` row there blocks the gate, the sheet's sampling, `load` and the dbt switch for that dish at
   that draft hash, whether or not its review file is still in the folder. With a database and something to gate,
   a review id the database expects (`expected_review_ids`) that no file in the folder has stops the gate and the
   `sheet` command (status REFUSED, RESTORE_MSG); with nothing to gate the run reports how many it did not check.
4. Refused review files (#384, AC-11-83): a refused REVIEW_GLOB file or a refused current sheet records nothing and
   approves nothing, but its rows whose verdict trims and lower-cases to `wrong` still block (that hash when the hash
   cell is 64 hex, else the dish at every hash); with any refused file the gate writes no `sheet` row (status
   REVIEW_FILE_REFUSED), and one that cannot be scanned stops every approval of the run. `sheet` refuses (exit 1) on a
   refused review file or a refused current sheet; `run` / `stage` / `status` print `refused_file_lines`.
"""

from __future__ import annotations

import argparse
import csv
import fnmatch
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
from functools import cache, lru_cache
from pathlib import Path
from typing import Any

from flavor_pipeline import lexicon as lx
from flavor_pipeline import unicode_classes as uc
from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.normalize import norm
from flavor_pipeline.quality import Step

SOURCE = "composition_draft"
DRAFT_DIR = "composition_draft"
SHEET_FILE = "spot_check_composition.csv"
DRAFTS_FILE = "drafts.csv"
# the owner's saved reviews (AC-11-56 Owner review, #355): every file named like REVIEW_GLOB in the draft folder is
# read (git-ignored, never committed); REVIEW_FILE is the first, the review of the 83-row sheet of 2026-12-27
REVIEW_GLOB = "spot_check_composition_owner_reviewed_*.csv"
REVIEW_FILE = "spot_check_composition_owner_reviewed_2026-12-27.csv"
EXPANSION_RULES_PATH = REPO_ROOT / "data" / "seed" / "draft_expansion_rules.json"
# #428 (AC-11-112, AC-11-76): the per-dish ingredient removals; the file `dbt build` seeds, read from the checkout so
# the removed_by_rule kind needs no database table before the build (AC-11-104)
INGREDIENT_REMOVALS_PATH = REPO_ROOT / "data" / "seed" / "dietary" / "relabel_ingredient_removals.csv"
INGREDIENT_REMOVAL_COLUMNS = ("dish_id", "tier", "item", "remove", "corrected_item", "decided_by", "decided_on",
                              "issue", "reason")
SAMPLE_SIZE = 10  # owner decision 2026-12-26; the owner may ask for a larger sheet
# AC-11-77 (#335; default 10 since #373, the data-labelling rule of CLAUDE.md, before 20): `sheet --max-rows` default;
# the capped groups fill the slots up to it
SHEET_MAX_ROWS = 10
DEFAULT_SEED = 264
ASIAN_SHARE = 0.6  # at least 6 of every 10 sampled rows come from ASIAN_REGIONS, at least half of those from China
CHINA = "China"
# East, Southeast and South Asian regions of the catalog (coordinator 2026-12-26)
ASIAN_REGIONS = ("China", "Japan", "Korea", "Thailand", "Vietnam", "Philippines", "Malaysia, Singapore, Indonesia",
                 "Myanmar, Cambodia, Laos", "India", "Other South Asia")
FAMOUS_REGIONS = ("United States", "France", "Italy")
FAMOUS_MAX = 2
# AC-11-77 Capped order (#373): the famous dishes of a capped group by country_code (US, FR, IT), then China (CN)
FAMOUS_COUNTRIES = ("US", "FR", "IT")
CHINA_COUNTRY = "CN"
VERDICTS = ("ok", "wrong")
KIND_SHEET, KIND_OWNER = "sheet", "owner_review"
APPROVAL_COLUMNS_V1 = ["dish_id", "label_version", "draft_sha256", "sheet_sha256", "approved_at"]
APPROVAL_COLUMNS = [*APPROVAL_COLUMNS_V1, "approval_kind", "review_id"]
REVIEW_COLUMNS = ("dish_id", "draft_sha256", "verdict", "note")
# #334 (AC-11-67): the owner's verdicts, staged by the gate and appended to raw.composition_owner_reviews by `load`
VERDICT_FILE = "composition_owner_reviews.csv"
VERDICT_COLUMNS = ["dish_id", "draft_sha256", "verdict", "review_id", "review_file", "recorded_at", "source"]
VERDICT_TABLE = "raw.composition_owner_reviews"
# #390 (AC-11-88): the `wrong` rows of a refused review file that the gate can scan, loaded before the verdicts
REFUSED_WRONGS_FILE = "composition_refused_wrongs.csv"
REFUSED_WRONGS_COLUMNS = ["dish_id", "marked_sha256", "refused_file_sha256", "review_file", "refusal_reason",
                          "recorded_at", "source"]
REFUSED_WRONGS_TABLE = "raw.composition_refused_wrongs"
# #373 (AC-11-76): the drafts built from the delivered (uncorrected) names
DELIVERED_MODEL = "intermediate.int_composition_draft_delivered"
DELIVERED_MODEL_MISSING_MSG = (
    "removed_unknown: a name correction applies to a pending dish but intermediate.int_composition_draft_delivered "
    "is missing, so its removed_by_rule is unknown; nothing is approved and no sheet is written: run `dbt build` "
    "first (AC-11-76)")
# a null-hash ("any hash") row blocks until raw.composition_owner_reviews holds a row for the dish recorded later
_REFUSED_BLOCKING_SQL = """
    select r.dish_id, r.marked_sha256
      from raw.composition_refused_wrongs as r
     where r.marked_sha256 is not null
        or not exists (select 1 from raw.composition_owner_reviews as o
                        where o.dish_id = r.dish_id and o.recorded_at > r.recorded_at)"""
_REFUSED_PENDING_SQL = """
    select count(*)
      from raw.composition_refused_wrongs as r
      join intermediate.int_composition_draft as x on x.dish_id = r.dish_id
     where r.marked_sha256 = x.draft_sha256
        or (r.marked_sha256 is null
            and not exists (select 1 from raw.composition_owner_reviews as o
                             where o.dish_id = r.dish_id and o.recorded_at > r.recorded_at))"""
_REFUSED_APPROVALS_SQL = """
    select count(*)
      from raw.composition_draft_approvals as a
     where exists (
           select 1 from raw.composition_refused_wrongs as r
            where r.dish_id = a.dish_id
              and (r.marked_sha256 = a.draft_sha256
                   or (r.marked_sha256 is null
                       and not exists (select 1 from raw.composition_owner_reviews as o
                                        where o.dish_id = r.dish_id and o.recorded_at > r.recorded_at))))"""
# #334 (AC-11-68 Refusal): a review id the database expects is missing from the draft folder
REFUSED = "refused_review_file_missing"
RESTORE_MSG = "restore the review file byte for byte into data/external/composition_draft/"
# #383 (AC-11-68 Present but refused): an expected review id whose every file in the folder the gate refuses
UNREADABLE = "refused_review_file_unreadable"
KEEP_MSG = "keep it in data/external/composition_draft/, fix the reason and run again; do not delete or replace it"
# #383 (AC-11-68 Database connection): every gate connection fails within about 10 s instead of hanging
CONNECT_TIMEOUT = 10
# #384 (AC-11-83): a refused review file (or refused current sheet) in the folder stops every `sheet` approval
REVIEW_FILE_REFUSED = "review_file_refused"
UNSCANNABLE_MSG = "cannot be scanned: no approval written this run"
# #390 (AC-11-83 Messages, rewritten for AC-11-88): a scannable refused file's `wrong` rows are recorded; an
# unscannable one records nothing, so deleting it would drop its block
FIX_FILE_MSG = "fix this file; its wrong rows are recorded and keep blocking (AC-11-88)"
FIX_FILE_UNSCANNABLE_MSG = "fix this file, don't delete it: it cannot be scanned, so nothing from it is recorded"
# [safety] #420 (AC-11-104): without the database state (no URL, or the draft read failed) the gate approves nothing
DATABASE_REQUIRED = "database_required"
DATABASE_REQUIRED_MSG = ("database_required: the gate could not read the current drafts from the database (no "
                         "database URL, or the draft read failed), so no approval row was written this run; the "
                         "verdict rows are still staged, and the approvals are decided on the next run with the "
                         "database (AC-11-104)")
# #420 (AC-11-104 (f)): the dbt models `state_from_db` reads (the draft models). An undefined-table error (42P01)
# naming one of them, or an undefined column (42703) of one of them (DRAFT_MODEL_COLUMNS), is a draft model not built
# yet (a fresh database, or a column only a later `dbt build` adds): the run goes on, status DRAFT_NOT_BUILT. Any
# other failed draft read (connection, permission, an undefined table or column not of a draft model, any other
# error) stops `run`, `stage` and `all`. The
# raw.* tables it reads are created by migrations, not by `dbt build`, and are not listed.
DRAFT_MODELS = frozenset({
    "marts.dim_dish",
    "intermediate.int_composition_draft",
    "intermediate.int_dish_ingredients_draft",
    "intermediate.int_dietary_derived_draft",
    "intermediate.int_composition_draft_delivered",
})
_UNDEFINED_RELATION = re.compile(r'relation "([^"]+)" does not exist')
# #420 (AC-11-104 (f), 42703 carve-out): per draft model, the aliases the drafts read (`state_from_connection`,
# `_name_corrections`) writes before its columns ("" = an unqualified column) and the columns it reads there. Postgres
# names the alias, not the table, in an undefined-column error; this map turns it into the relation, and the catalog
# then confirms the relation exists and lacks the column. Keep it in step with those queries (the built-schema test
# fails on a typo either way).
DRAFT_MODEL_COLUMNS: dict[str, tuple[frozenset[str], frozenset[str]]] = {
    "marts.dim_dish": (frozenset({"d", "c"}), frozenset({
        "dish_id", "concept_id", "canonical_name", "variant_label", "version_note", "country_code", "country_source",
        "region", "meal_role", "pop_global", "is_common_version", "flavour_grammar_relabel", "source"})),
    "intermediate.int_composition_draft": (frozenset({"x"}), frozenset({
        "dish_id", "label_version", "draft_sha256", "is_structure_known"})),
    "intermediate.int_dish_ingredients_draft": (frozenset({""}), frozenset({
        "dish_id", "tier", "ingredient", "is_optional", "position"})),
    "intermediate.int_dietary_derived_draft": (frozenset({""}), frozenset({"dish_id", "rule", "status"})),
    "intermediate.int_composition_draft_delivered": (frozenset({""}), frozenset({
        "dish_id", "delivered_canonical_name", "canonical_name", "delivered_variant_label", "variant_label",
        "flavour_grammar_delivered"})),
}
# Postgres's undefined-column messages: `column d.x does not exist`, `column "x" does not exist`
_UNDEFINED_COLUMN = re.compile(r'^column (?:([A-Za-z_][\w$]*)\.([A-Za-z_][\w$]*)|"([^"]+)") does not exist$')
# AC-11-104 (f): the status of the not-built-yet carve-out (the run goes on, approving nothing)
DRAFT_NOT_BUILT = "draft_not_built"
SHEET_WIDE_NOT_RUN_MSG = ("sheet-wide pass did not run: a review file in the draft folder is refused (AC-11-83); "
                          "no `sheet` approval row was written")
GROUP_COMMON, GROUP_SAMPLE = "common", "sample"
GROUP_CHANGED, GROUP_WRONG, GROUP_FLAGGED = "changed_draft", "wrong_fixed", "flagged"
GROUP_REMOVED = "removed_add"  # #335 (AC-11-77): a pending dish with a non-blank removed_by_rule
PER_DISH_GROUPS = (GROUP_CHANGED, GROUP_WRONG, GROUP_FLAGGED, GROUP_REMOVED)
REMOVED_COLUMN = "removed_by_rule"
DRAFTS_COLUMNS = ["dish_id", "label_version", "draft_sha256", "is_structure_known", "country_code", "country_source",
                  "is_common", "flagged", REMOVED_COLUMN, "owner_approved", "required"]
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
                 "meal_role", "draft_ingredients", "hidden_found", "label_warn", REMOVED_COLUMN, *RULES, "draft_sha256",
                 "verdict", "note"]

SCOPE_ITEM, SCOPE_DESCRIPTION = "item", "description"
TIERS = ("base", "body", "accent")


@dataclass(frozen=True)
class Rule:
    """One expansion rule (AC-11-55): `item` rules expand a draft grammar item (and, in the label-composition check,
    the description texts); `description` rules add to `tier` from the description texts (dbt only).
    `retired_adds` (#335, AC-11-73): names the load removes from the stored `adds` (rules-file entries only)."""
    trigger: str
    adds: tuple[str, ...]
    scope: str = SCOPE_ITEM
    exceptions: tuple[str, ...] = ()
    tier: str | None = None
    retired_adds: tuple[str, ...] = ()


ExpansionRules = tuple[Rule, ...]


# ---------------------------------------------------------------- expansion rules (AC-11-55)

def load_expansion_rules(path: Path | None = None) -> ExpansionRules:
    """The rules of `data/seed/draft_expansion_rules.json` (default: EXPANSION_RULES_PATH, read at call time). Raises
    ValueError unless every entry has a non-blank `trigger`, a non-empty `adds` list of non-blank names, a `scope` of
    `item` (the default) or `description`, an `exceptions` list of non-blank phrases (default none), a `tier` (base,
    body or accent) exactly on `description` rules, a `retired_adds` list of non-blank names (default none) that
    shares no name with `adds` after `norm` (AC-11-73), no other key, and one entry per (trigger, scope)."""
    return _load_rules(Path(EXPANSION_RULES_PATH if path is None else path))


def _names(v: Any) -> bool:
    return isinstance(v, list) and all(isinstance(a, str) and norm(a) for a in v)


@cache
def _load_rules(path: Path) -> ExpansionRules:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as e:
        raise ValueError(f"expansion rules file {path}: {e}") from e
    entries = data.get("rules") if isinstance(data, dict) else data
    if not isinstance(entries, list) or not entries:
        raise ValueError(f"{path.name}: `rules` must be a non-empty list")
    out, seen = [], set()
    for i, e in enumerate(entries):
        if not isinstance(e, dict):
            raise ValueError(f"{path.name}: rule {i} is not an object")
        trigger, adds = e.get("trigger"), e.get("adds")
        scope, exceptions, tier = e.get("scope", SCOPE_ITEM), e.get("exceptions", []), e.get("tier")
        retired = e.get("retired_adds", [])
        if not isinstance(trigger, str) or not norm(trigger):
            raise ValueError(f"{path.name}: rule {i} has no trigger")
        extra = sorted(set(e) - {"trigger", "adds", "scope", "exceptions", "tier", "retired_adds"})
        if extra:
            raise ValueError(f"{path.name}: rule {trigger!r} has unknown key(s) {', '.join(extra)}")
        if not _names(adds) or not adds:
            raise ValueError(f"{path.name}: rule {trigger!r} needs a non-empty `adds` list of ingredient names")
        if scope not in (SCOPE_ITEM, SCOPE_DESCRIPTION):
            raise ValueError(f"{path.name}: rule {trigger!r} has scope {scope!r} (item or description)")
        if not _names(exceptions):
            raise ValueError(f"{path.name}: rule {trigger!r} needs an `exceptions` list of phrases")
        if not _names(retired):
            raise ValueError(f"{path.name}: rule {trigger!r} needs a `retired_adds` list of ingredient names")
        both = sorted({norm(a) for a in adds} & {norm(x) for x in retired})
        if both:
            raise ValueError(f"{path.name}: rule {trigger!r} lists {', '.join(both)} in both `adds` and "
                             "`retired_adds` (AC-11-73)")
        if scope == SCOPE_ITEM and tier is not None:
            raise ValueError(f"{path.name}: item rule {trigger!r} has a tier (only description rules have one)")
        if scope == SCOPE_DESCRIPTION and tier not in TIERS:
            raise ValueError(f"{path.name}: description rule {trigger!r} needs a tier of {', '.join(TIERS)}")
        if (norm(trigger), scope) in seen:
            raise ValueError(f"{path.name}: trigger {trigger!r} appears twice as a {scope} rule")
        seen.add((norm(trigger), scope))
        out.append(Rule(trigger, tuple(adds), scope, tuple(exceptions), tier, tuple(retired)))
    return tuple(out)


# AC-11-103 (#410, #418) [safety]: list items. A text an expansion rule reads splits into list items at every
# separator character of the ORIGINAL text (unicode_classes.is_separator: not a letter, number or mark, except space,
# tab, hyphens, apostrophes and `&`) and at the whole separator words below; an exception shields its trigger only
# where its occurrence lies within one list item. The SQL twin is the macro list_item_ids
# (pipeline/dbt/macros/composition.sql), whose character classes are generated from the same definitions.
SEPARATOR_WORDS = frozenset({"and", "or", "with", "plus"})


@lru_cache(maxsize=65536)
def _is_separator(c: str) -> bool:
    return uc.is_separator(c)


@lru_cache(maxsize=65536)
def _norm_gap(c: str) -> bool:
    return uc.norm_gap(c)


@lru_cache(maxsize=65536)
def list_items(text: str | None) -> tuple[str, tuple[tuple[int, int], ...]]:
    """AC-11-103: `norm(text)` and the character ranges [start, end) of its list items in it. The split reads the
    original text's characters; a separator word is an item of its own. Fail closed, every word its own item (an
    exception of several words then never applies), when the text holds a character SQL `lexicon_norm` and `norm`
    may normalise differently (SQL = Python (c)) or when the words of the pieces are not `norm(text)`."""
    n = norm(text)
    src = text or ""
    ws: list[str] = []
    ids: list[int] = []
    if any(_norm_gap(c) for c in src):
        ws = n.split()
        ids = list(range(len(ws)))
    else:
        pieces, cur = [], []
        for c in src:
            if _is_separator(c):
                pieces.append("".join(cur))
                cur = []
            else:
                cur.append(c)
        pieces.append("".join(cur))
        item = 0
        for piece in pieces:
            item += 1
            for w in norm(piece).split():
                if w in SEPARATOR_WORDS:
                    ws.append(w)
                    ids.append(item + 1)
                    item += 2
                else:
                    ws.append(w)
                    ids.append(item)
        if " ".join(ws) != n:
            ws, ids = n.split(), list(range(len(n.split())))
    ranges: dict[int, tuple[int, int]] = {}
    pos = 0
    for w, i in zip(ws, ids, strict=True):
        ranges[i] = (ranges.get(i, (pos, pos))[0], pos + len(w))
        pos += len(w) + 1
    return n, tuple(ranges.values())


def _within_item(span: tuple[int, int], items: Sequence[tuple[int, int]]) -> bool:
    return any(a <= span[0] and span[1] <= b for a, b in items)


def _found_in_items(text: str | None, terms: Sequence[str], exceptions: Sequence[str]) -> list[str]:
    """Normalised `terms` occurring in `text` (raw) outside every occurrence of the normalised `exceptions` that lies
    within one list item (AC-11-103); trigger matching itself is the lexicon matching, unchanged."""
    n, items = list_items(text)
    if not n:
        return []
    shields = [(s, e) for _, s, e in lx._spans(n, exceptions) if _within_item((s, e), items)]
    return sorted({t for t, s, e in lx._spans(n, terms) if not any(a <= s and e <= b for a, b in shields)})


def _exception_in_item(text: str | None, exception: str) -> bool:
    """The normalised `exception` has an occurrence within one list item of `text` (raw)."""
    n, items = list_items(text)
    return bool(exception) and any(_within_item((s, e), items) for _, s, e in lx._spans(n, (exception,)))


def expand_texts(texts: Sequence[str | None], rules: ExpansionRules) -> list[str]:
    """The texts plus every ingredient an `item` expansion rule adds for a trigger they name (whole words, plurals),
    outside the rule's exceptions within one list item (AC-11-56: the item rules also expand the description texts;
    AC-11-103)."""
    out = [t or "" for t in texts]
    for text in list(out):
        if not norm(text):
            continue
        for r in rules:
            if r.scope == SCOPE_ITEM and _found_in_items(text, (norm(r.trigger),), [norm(x) for x in r.exceptions]):
                out.extend(r.adds)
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
               lex: dict, rules: ExpansionRules | None = None, *, canonical_name: str | None = None) -> list[str]:
    """AC-11-51 on a pending dish against its expanded draft composition (AC-11-56, #355): lexicon terms (hidden
    forms included) its canonical name, variant_label, the `<variant>` part of its id or its version_note name, after
    the `item` expansion rules (AC-11-55), that no expanded draft ingredient names (terms compared strictly). A name
    never sets a status: this only flags the dish."""
    rules = load_expansion_rules() if rules is None else rules
    texts = (canonical_name, variant_label, dish_id.split("/", 1)[1] if "/" in dish_id else "", version_note)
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


def _occurs(texts: Sequence[str], phrase: str, exceptions: Sequence[str]) -> bool:
    """The normalised phrase occurs in one of the (raw) texts outside every exception occurrence that lies within
    one list item (AC-11-103)."""
    return bool(phrase) and any(_found_in_items(t, (phrase,), exceptions) for t in texts)


def removed_by_rule(grammar_items: Sequence[str | None], descriptions: Sequence[str | None],
                    draft_items: Sequence[str | None], rules: ExpansionRules,
                    file_rules: ExpansionRules = (),
                    corrected: Sequence[tuple[str, str, Sequence[str | None]]] = (),
                    ingredient_removals: Sequence[tuple[str, str, str, str]] = ()) -> str:
    """AC-11-76 (#335) [safety]: each ingredient a rule did not add to this dish because of an exception or a retired
    name, for the reviewer only (it sets no status, flag or group by itself; a non-blank value makes the dish a
    removal dish, AC-11-77). `rules` are the loaded rules (raw.draft_expansion_rules, as dbt expands the drafts),
    `file_rules` the rules file's entries (their `retired_adds`). The texts a rule's scope reads: an `item` rule the
    relabel grammar items, a `description` rule the description texts (canonical name, variant_label, `<variant>`
    id part, version_note). Matching is the lexicon matching (whole words, plurals); an exception applies only within
    one list item (AC-11-103).

    - an ingredient of a rule's `adds` that no expanded draft item names, where the trigger occurs in those texts
      only inside an occurrence of one of its exceptions: `<ingredient> (exception "<phrase>" of <scope> rule
      "<trigger>")`;
    - a `retired_adds` name of a rule that fires on the dish (its trigger occurs outside its exceptions) that no
      expanded draft item names: `<ingredient> (retired from <scope> rule "<trigger>")`;
    - (#373, AC-11-98) for each `corrected` (delivered text, corrected text, items of the draft built from the
      delivered name and label: dbt intermediate.int_composition_draft_delivered), every ingredient that draft names
      and no expanded draft item names: `<ingredient> (name corrected: "<delivered>" -> "<corrected>")`;
    - (#428, AC-11-112) for each applied `ingredient_removals` row of the dish (remove, item, corrected_item, issue),
      the `remove` phrase when no expanded draft item names it:
      `<remove> (ingredient removed, <issue>: "<item>" -> "<corrected_item>")`.

    Entries sorted (by ingredient, then rule) and joined by `; `; blank when there are none."""
    items_n = [x for x in grammar_items if x and norm(x)]  # raw texts: list items need the separators (AC-11-103)
    desc_n = [x for x in descriptions if x and norm(x)]
    draft_n = [x for x in draft_items if x and norm(x)]

    def named(ingredient: str) -> bool:
        return _occurs(draft_n, norm(ingredient), ())

    entries: set[tuple[str, str, str, str]] = set()
    for r in rules:
        trig, exc = norm(r.trigger), [norm(x) for x in r.exceptions]
        texts = items_n if r.scope == SCOPE_ITEM else desc_n
        if not exc or not _occurs(texts, trig, ()) or _occurs(texts, trig, exc):
            continue
        shields = [x for x, xn in zip(r.exceptions, exc, strict=True)
                   if xn and lx._found(xn, (trig,), ()) and any(_exception_in_item(t, xn) for t in texts)]
        for a in r.adds:
            if not named(a):
                for x in shields or list(r.exceptions):
                    entries.add((a, r.trigger, r.scope,
                                 f'{a} (exception "{x}" of {r.scope} rule "{r.trigger}")'))
    loaded = {(norm(r.trigger), r.scope): r for r in rules}
    for f in file_rules:
        if not f.retired_adds:
            continue
        r = loaded.get((norm(f.trigger), f.scope), f)  # fires as dbt fires it: the loaded exceptions
        texts = items_n if f.scope == SCOPE_ITEM else desc_n
        if not _occurs(texts, norm(r.trigger), [norm(x) for x in r.exceptions]):
            continue
        for a in f.retired_adds:
            if not named(a):
                entries.add((a, f.trigger, f.scope, f'{a} (retired from {f.scope} rule "{f.trigger}")'))
    for delivered, corrected_text, delivered_items in corrected:
        for a in dict.fromkeys(x for x in delivered_items if x and norm(x)):
            if not named(a):
                entries.add((a, delivered, "name", f'{a} (name corrected: "{delivered}" -> "{corrected_text}")'))
    for remove, item, corrected_item, issue in ingredient_removals:
        if norm(remove) and not named(remove):
            entries.add((remove, item, "removal",
                         f'{remove} (ingredient removed, {issue}: "{item}" -> "{corrected_item}")'))
    return "; ".join(text for *_, text in sorted(entries))


# ---------------------------------------------------------------- the state of the pending drafts

@dataclass
class State:
    """The pending dishes' current drafts, from the database. #420 (AC-11-104): drafts.csv is read into a State only
    when the folder has no sheet and no review file (AC-11-68 Nothing to gate), where the gate approves nothing."""
    dishes: list[dict[str, Any]]  # dish_id, label_version, draft_sha256, is_structure_known, country_ok, is_common
    flagged: dict[str, list[str]]  # dish_id -> label_warn terms (flagged dishes only)
    owner_approved: set[str] = field(default_factory=set)  # a matching owner_review approval is already loaded
    ingredients: dict[str, list[tuple]] = field(default_factory=dict)
    statuses: dict[str, dict[str, str]] = field(default_factory=dict)
    from_database: bool = False
    # #335 (AC-11-76, AC-11-77): dish_id -> its non-blank removed_by_rule text (removal dishes only)
    removed: dict[str, str] = field(default_factory=dict)
    # a drafts.csv without the removed_by_rule column (read only with nothing to gate, #420): the removal dishes are
    # unknown
    removed_unknown: bool = False
    # #373 (AC-11-76 Missing model): a name correction applies to a pending dish but
    # intermediate.int_composition_draft_delivered is missing, so its removals are unknown (removed_unknown is set)
    delivered_model_missing: bool = False
    # #334 (AC-11-67 Block): (dish_id, draft_sha256) of every `wrong` row in raw.composition_owner_reviews
    wrong_db: set[tuple[str, str]] = field(default_factory=set)
    # #334 (AC-11-68): review id -> recorded review_file of every review id the database expects in the draft folder
    expected_ids: dict[str, str | None] = field(default_factory=dict)
    # #409 (AC-11-102 [safety]): (dish_id, label_version, draft_sha256) of every loaded `owner_review` approval of a
    # pending dish's current draft that AC-11-67 Later wrong voids (and no standing approval of the same draft); empty
    # without a database
    voided_approvals: set[tuple[str, str, str]] = field(default_factory=set)

    def voided(self, dish_id: str) -> bool:
        """AC-11-102: the dish's loaded approval of its current draft is voided by AC-11-67 Later wrong."""
        d = self.by_id.get(dish_id)
        return d is not None and (dish_id, d["label_version"], d["draft_sha256"]) in self.voided_approvals

    @property
    def by_id(self) -> dict[str, dict[str, Any]]:
        return {d["dish_id"]: d for d in self.dishes}

    def eligible(self, dish_id: str) -> bool:
        d = self.by_id.get(dish_id)
        return bool(d and d["is_structure_known"] and d["country_ok"])


def _country_ok(d: dict[str, Any]) -> bool:
    return bool((d.get("country_code") or "").strip()) or d.get("country_source") == "shared"


def _db_rules(conn) -> ExpansionRules:
    """The loaded rules (raw.draft_expansion_rules), as dbt expands the drafts with them; the seed file before the
    table exists."""
    if conn.execute("select to_regclass('raw.draft_expansion_rules')").fetchone()[0] is None:
        return load_expansion_rules()
    return tuple(Rule(t, tuple(a), s, tuple(x), tier) for t, a, s, x, tier in conn.execute(
        "select trigger, adds, scope, exceptions, tier from raw.draft_expansion_rules order by trigger, scope"))


def state_from_connection(conn, lex: dict | None = None) -> State:
    """The pending dishes, their drafts, the label-composition check on them (AC-11-56) and their removed_by_rule
    (AC-11-76: the loaded rules and the `retired_adds` of the rules file at EXPANSION_RULES_PATH; #428, AC-11-112: the
    applied rows of the ingredient removals file at INGREDIENT_REMOVALS_PATH)."""
    lex = lex or lx.load_lexicon()
    cur = conn.execute(
        """select d.dish_id, d.concept_id, d.canonical_name, d.variant_label, d.version_note, d.country_code,
                  d.country_source, d.region, d.meal_role, d.pop_global, d.is_common_version,
                  d.flavour_grammar_relabel,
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
    file_rules = load_expansion_rules()
    removals = load_ingredient_removals()
    named_corrections = _name_corrections(conn)
    model_missing = named_corrections is None
    corrected = named_corrections or {}
    current = {d["dish_id"]: (d["label_version"], d["draft_sha256"]) for d in dishes}
    # #390 (AC-11-88 Block (1), (2)): a blocking row of raw.composition_refused_wrongs counts as a `wrong` row; an
    # unreleased any-hash row blocks the dish at its current hash
    wrong_db = db_wrong_hashes(conn) | refused_blocked_hashes(conn, {i: h for i, (_, h) in current.items()})
    # an approval on a hash with a `wrong` row is no approval (AC-11-67 Block (4))
    # #373 (AC-11-67 Later wrong): an approval with a `wrong` of its dish (any hash) recorded later is no approval
    standing = {(dish_id, lv, h) for dish_id, lv, h in conn.execute(_owner_approvals_query(conn), (KIND_OWNER,))
                if current.get(dish_id) == (lv, h)}
    owner_approved = {dish_id for dish_id, lv, h in standing if (dish_id, h) not in wrong_db}
    # #409 (AC-11-102 [safety]): the current-draft approvals AC-11-67 Later wrong voids, with no standing approval of
    # the same (dish, version, hash): a review-file `ok` on that hash is the voided approval and does not count
    voided = {(dish_id, lv, h) for dish_id, lv, h in conn.execute(_owner_approvals_query(conn, voided=True),
                                                                  (KIND_OWNER,))
              if current.get(dish_id) == (lv, h)} - standing
    flagged: dict[str, list[str]] = {}
    removed: dict[str, str] = {}
    for d in dishes:
        d["is_common"] = bool(d["is_common_version"] and d["concept_has_catalog"])
        d["country_ok"] = _country_ok(d)
        d["is_structure_known"] = bool(d["is_structure_known"])
        names = [i[1] for i in ingredients.get(d["dish_id"], [])]
        warn = label_warn(d["variant_label"], d["dish_id"], d["version_note"], names, lex, rules,
                          canonical_name=d["canonical_name"])
        if warn:
            flagged[d["dish_id"]] = warn
        descriptions = (d["canonical_name"], d["variant_label"],
                        d["dish_id"].split("/", 1)[1] if "/" in d["dish_id"] else "", d["version_note"])
        grammar = _grammar(d.pop("flavour_grammar_relabel", None))
        text = removed_by_rule(_grammar_items(grammar), descriptions, names, rules, file_rules,
                               corrected.get(d["dish_id"], ()),
                               applied_removals(removals.get(d["dish_id"], ()), grammar))
        if text:
            removed[d["dish_id"]] = text
    model_missing = model_missing and _has_name_correction(conn, [d["dish_id"] for d in dishes])
    return State(dishes, flagged, owner_approved, ingredients, statuses, from_database=True, removed=removed,
                 removed_unknown=model_missing, delivered_model_missing=model_missing,
                 wrong_db=wrong_db, expected_ids=expected_review_ids(conn), voided_approvals=voided)


def _name_corrections(conn) -> dict[str, list[tuple[str, str, list[str]]]] | None:
    """#373 (AC-11-76, AC-11-98): dish_id -> (delivered text, corrected text, items of the draft built from the
    delivered name and label) for every pending dish whose applied correction changed its canonical_name or
    variant_label (dbt intermediate.int_composition_draft_delivered). The name pair is shown when the name changed,
    else the label pair. None when the model does not exist (the caller fails closed, AC-11-76 Missing model)."""
    if not _has_table(conn, DELIVERED_MODEL):
        return None
    out: dict[str, list[tuple[str, str, list[str]]]] = {}
    for dish_id, dn, cn, dl, cl, grammar in conn.execute(
            """select dish_id, delivered_canonical_name, canonical_name, delivered_variant_label, variant_label,
                      flavour_grammar_delivered
                 from intermediate.int_composition_draft_delivered order by dish_id"""):
        delivered, now = (dn, cn) if (dn or "") != (cn or "") else (dl, cl)
        out[dish_id] = [(delivered or "", now or "", _grammar_items(grammar))]
    return out


def _has_name_correction(conn, pending: Sequence[str]) -> bool:
    """#373 (AC-11-76 Missing model): raw.relabel_corrections sets a canonical_name or variant_label for one of the
    pending dishes. Fail closed: an entry that would leave the delivered text unchanged counts too."""
    if not pending or not _has_table(conn, "raw.relabel_corrections"):
        return False
    return bool(conn.execute(
        "select exists (select 1 from raw.relabel_corrections where dish_id = any(%s) "
        "and (canonical_name is not null or variant_label is not null))", (list(pending),)).fetchone()[0])


def _grammar(grammar: Any) -> dict:
    """A relabel grammar ({tier: [{ingredient, ...}]}) from jsonb or its text; {} when it is not an object."""
    if isinstance(grammar, str):
        try:
            grammar = json.loads(grammar)
        except json.JSONDecodeError:
            return {}
    return grammar if isinstance(grammar, dict) else {}


def _tier_items(grammar: Any, tier: str) -> list[str]:
    items = _grammar(grammar).get(tier)
    return [i["ingredient"] for i in items if isinstance(i, dict) and isinstance(i.get("ingredient"), str)] \
        if isinstance(items, list) else []


def _grammar_items(grammar: Any) -> list[str]:
    """The ingredient texts of a relabel grammar ({tier: [{ingredient, ...}]}, jsonb or its text)."""
    return [i for tier in _grammar(grammar) for i in _tier_items(grammar, tier)]


def load_ingredient_removals(path: Path | None = None) -> dict[str, list[dict[str, str]]]:
    """#428 (AC-11-112, AC-11-76): dish_id -> its rows of the ingredient removals file (the dbt seed
    relabel_ingredient_removals, read from the checkout). A missing file has no rows; a file without the columns of
    AC-11-112 is refused (ValueError), so a removal is never silently left unshown."""
    p = Path(INGREDIENT_REMOVALS_PATH if path is None else path)
    if not p.exists():
        return {}
    with p.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        missing = [c for c in INGREDIENT_REMOVAL_COLUMNS if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"{p.name}: missing columns {missing} (AC-11-112)")
        out: dict[str, list[dict[str, str]]] = {}
        for r in reader:
            out.setdefault((r["dish_id"] or "").strip(), []).append(r)
    return out


def applied_removals(rows: Sequence[dict[str, str]], grammar: Any) -> list[tuple[str, str, str, str]]:
    """#428 (AC-11-112 Shown to the owner): (remove, item, corrected_item, issue) of each row stg_relabel__dishes
    applied to this grammar (the dish's current relabel grammar, after the removals): the row's tier holds
    `corrected_item` and no longer holds `item` (exact texts, as the staging model replaces them). A row that did not
    apply (an absent or stale item, or an invalid row, which the error test assert_ingredient_removal_valid stops)
    shows nothing."""
    out = []
    for r in rows:
        items = _tier_items(grammar, r["tier"])
        if r["corrected_item"] in items and r["item"] not in items:
            out.append((r["remove"], r["item"], r["corrected_item"], r["issue"]))
    return out


def state_from_db(url: str) -> State:
    import psycopg

    with psycopg.connect(url, connect_timeout=CONNECT_TIMEOUT) as conn:
        return state_from_connection(conn)


def missing_draft_model(e: BaseException) -> str | None:
    """#420 (AC-11-104 (f) carve-out): the draft model (DRAFT_MODELS) an undefined-table error (SQLSTATE 42P01)
    names, else None. Fail closed: any other error class, a message naming no relation, or a relation not in
    DRAFT_MODELS gives None (the run stops)."""
    import psycopg

    if not isinstance(e, psycopg.errors.UndefinedTable):
        return None
    diag = getattr(e, "diag", None)
    text = (getattr(diag, "message_primary", None) if diag is not None else None) or str(e)
    m = _UNDEFINED_RELATION.search(text)
    return m.group(1) if m and m.group(1) in DRAFT_MODELS else None


def missing_draft_column(e: BaseException, conn) -> tuple[str, str] | None:
    """#420 (AC-11-104 (f) carve-out for 42703): (draft model, column) when `e` is an undefined-column error (SQLSTATE
    42703) of the drafts read and the column belongs to a relation in DRAFT_MODELS, else None. Postgres names the
    query's alias, not the table, so the alias and column are looked up in DRAFT_MODEL_COLUMNS, and the catalog
    (`conn`, a working connection to the same database) must confirm that the relation exists and lacks the column.
    Fail closed: any other error class, an unparsable message, an alias or column the drafts read does not use on a
    draft model, a relation that has the column, or a failed catalog read gives None (the run stops)."""
    import psycopg

    if not isinstance(e, psycopg.errors.UndefinedColumn):
        return None
    diag = getattr(e, "diag", None)
    text = ((getattr(diag, "message_primary", None) if diag is not None else None) or str(e)).strip()
    m = _UNDEFINED_COLUMN.match(text)
    if not m:
        return None
    alias, column = (m.group(1), m.group(2)) if m.group(2) else ("", m.group(3))
    candidates = sorted(rel for rel, (aliases, columns) in DRAFT_MODEL_COLUMNS.items()
                        if alias in aliases and column in columns)
    try:
        for rel in candidates:
            exists, has_column = conn.execute(
                "select to_regclass(%s) is not null, exists (select 1 from pg_attribute where attrelid = "
                "to_regclass(%s) and attname = %s and attnum > 0 and not attisdropped)",
                (rel, rel, column)).fetchone()
            if exists and not has_column:
                return rel, column
    except psycopg.Error:
        return None
    return None


def draft_not_built_line(relation: str, column: str | None = None) -> str:
    """AC-11-104 (f): the one line that reports the not-built-yet carve-out (notes, run report, printed output)."""
    what = (f"the draft model {relation} has no column {column} yet" if column
            else f"the draft model {relation} does not exist yet")
    return (f"{DRAFT_NOT_BUILT}: {what} (it is built by `dbt build`), so the gate could not read the current drafts "
            "and no approval row was written this run; the verdict rows are still staged, the run goes on, and the "
            "approvals are decided on the next run after `dbt build` (AC-11-104 (f))")


# ---------------------------------------------------------------- the owner's verdicts in the database (#334)

def _has_table(conn, name: str) -> bool:
    return conn.execute("select to_regclass(%s)", (name,)).fetchone()[0] is not None


_LATER_WRONG_OWNER = ("exists (select 1 from raw.composition_owner_reviews as lw_o where lw_o.dish_id = a.dish_id "
                      "and lw_o.verdict = 'wrong' and lw_o.recorded_at > a.approved_at)")
_LATER_WRONG_REFUSED = ("exists (select 1 from raw.composition_refused_wrongs as lw_r where lw_r.dish_id = a.dish_id "
                        "and lw_r.recorded_at > a.approved_at)")


def _owner_approvals_query(conn, voided: bool = False):
    """The loaded `owner_review` approvals (dish_id, label_version, draft_sha256) that #373 (AC-11-67 Later wrong
    [safety]) does not void: no `wrong` of the dish, at any hash, recorded strictly later than `a.approved_at` (a
    `wrong` row of raw.composition_owner_reviews or any row of raw.composition_refused_wrongs); equal times: the
    approval counts. The Python twin of the dbt macro approval_voided_by_later_wrong; a table that does not exist yet
    holds no `wrong`. Parameter: the approval kind. #409 (AC-11-102): `voided=True` returns the voided approvals
    instead (the same rule, negated)."""
    from psycopg import sql

    voids = [sql.SQL(_LATER_WRONG_OWNER)] if _has_table(conn, VERDICT_TABLE) else []
    if _has_table(conn, REFUSED_WRONGS_TABLE):
        voids.append(sql.SQL(_LATER_WRONG_REFUSED))
    rule = sql.SQL(" or ").join(voids) if voids else sql.SQL("false")
    test = sql.SQL("({})" if voided else "not ({})").format(rule)
    return sql.SQL("select a.dish_id, a.label_version, a.draft_sha256 from raw.composition_draft_approvals as a "
                   "where a.approval_kind = %s and {}").format(test)


def db_wrong_hashes(conn) -> set[tuple[str, str]]:
    """(dish_id, draft_sha256) of every `wrong` row in raw.composition_owner_reviews (AC-11-67 Block); empty before
    the table exists."""
    if not _has_table(conn, VERDICT_TABLE):
        return set()
    return {(d, h) for d, h in conn.execute(
        "select dish_id, draft_sha256 from raw.composition_owner_reviews where verdict = 'wrong'")}


def db_refused_blocks(conn) -> tuple[set[tuple[str, str]], set[str]]:
    """#390 (AC-11-88 Blocking rows): ((dish_id, marked hash) of every hash row, dish ids of every unreleased any-hash
    row) of raw.composition_refused_wrongs; both empty before the table exists. A hash row is never released; an
    any-hash row is released once raw.composition_owner_reviews holds a row for the dish recorded later."""
    if not (_has_table(conn, REFUSED_WRONGS_TABLE) and _has_table(conn, VERDICT_TABLE)):
        return set(), set()
    hashed: set[tuple[str, str]] = set()
    any_hash: set[str] = set()
    for dish_id, h in conn.execute(_REFUSED_BLOCKING_SQL):
        if h is None:
            any_hash.add(dish_id)
        else:
            hashed.add((dish_id, h))
    return hashed, any_hash


def refused_blocked_hashes(conn, current: dict[str, str]) -> set[tuple[str, str]]:
    """#390 (AC-11-88 Block): the (dish_id, draft hash) pairs raw.composition_refused_wrongs blocks, an unreleased
    any-hash row giving its dish's current hash (`current`: dish_id -> current draft hash)."""
    hashed, any_hash = db_refused_blocks(conn)
    return hashed | {(i, current[i]) for i in any_hash if i in current}


def refused_wrong_counts(conn) -> dict[str, int] | None:
    """#390 (AC-11-88 Status): rows of raw.composition_refused_wrongs, how many block a pending dish at its current
    draft hash now, and how many standing approval rows they block. None before the table exists. Reads only."""
    if not (_has_table(conn, REFUSED_WRONGS_TABLE) and _has_table(conn, VERDICT_TABLE)):
        return None
    n = conn.execute("select count(*) from raw.composition_refused_wrongs").fetchone()[0]
    pending = 0
    if _has_table(conn, "intermediate.int_composition_draft"):
        pending = conn.execute(_REFUSED_PENDING_SQL).fetchone()[0]
    approvals = 0
    if _has_table(conn, "raw.composition_draft_approvals"):
        approvals = conn.execute(_REFUSED_APPROVALS_SQL).fetchone()[0]
    return {"rows": n, "blocking_pending": pending, "blocked_approvals": approvals}


def expected_review_ids(conn) -> dict[str, str | None]:
    """AC-11-68 Expected review ids: review_id -> its recorded review_file. Every review id of
    raw.composition_owner_reviews whose review_file is named like REVIEW_GLOB (the current sheet's verdicts are not
    expected: `sheet` overwrites that file by design), and every review id of an `owner_review` approval that has no
    verdict row (approvals written before the table; review_file None)."""
    out: dict[str, str | None] = {}
    has_verdicts = _has_table(conn, VERDICT_TABLE)
    if has_verdicts:
        for review_id, review_file in conn.execute(
                "select review_id, min(review_file) from raw.composition_owner_reviews group by review_id "
                "order by review_id"):
            if fnmatch.fnmatchcase(review_file, REVIEW_GLOB):
                out[review_id] = review_file
    if _has_table(conn, "raw.composition_draft_approvals"):
        ids = [r for (r,) in conn.execute(
            "select distinct review_id from raw.composition_draft_approvals where approval_kind = %s "
            "order by review_id", (KIND_OWNER,))]
        known: set[str] = set()
        if has_verdicts:
            known = {r for (r,) in conn.execute("select distinct review_id from raw.composition_owner_reviews")}
        for review_id in ids:
            if review_id not in known:
                out.setdefault(review_id, None)
    return out


def standing_approvals_on_wrong(conn) -> int:
    """AC-11-68 Status, AC-11-69 Pre-check: approval rows whose (dish_id, draft_sha256) has a `wrong` row."""
    if not (_has_table(conn, VERDICT_TABLE) and _has_table(conn, "raw.composition_draft_approvals")):
        return 0
    return conn.execute(
        "select count(*) from raw.composition_draft_approvals a where exists (select 1 from "
        "raw.composition_owner_reviews v where v.verdict = 'wrong' and v.dish_id = a.dish_id "
        "and v.draft_sha256 = a.draft_sha256)").fetchone()[0]


def folder_review_ids(draft_dir: Path) -> dict[str, str]:
    """sha256 -> file name of every file in the draft folder that can hold an expected review id: the files named
    like REVIEW_GLOB and the current sheet (AC-11-68: found by its bytes, not its name)."""
    d = Path(draft_dir)
    paths = [*review_files(d), *([d / SHEET_FILE] if (d / SHEET_FILE).is_file() else [])]
    return {hashlib.sha256(p.read_bytes()).hexdigest(): p.name for p in paths}


def missing_review_files(expected: dict[str, str | None], draft_dir: Path) -> list[dict[str, str | None]]:
    """The expected review ids no file in the folder has, with their recorded review_file."""
    found = folder_review_ids(draft_dir)
    return [{"review_id": rid, "review_file": name} for rid, name in sorted(expected.items()) if rid not in found]


def review_id_states(expected: dict[str, str | None], reviews: Sequence[Review]
                     ) -> tuple[list[dict[str, str | None]], list[dict[str, str | None]]]:
    """#383 (AC-11-68 Expected review ids, Present but refused): (missing, present but refused). An expected id is
    missing when no file in `reviews` (the folder's REVIEW_GLOB files and current sheet, as the gate reads them) has
    that sha256, and present but refused when every file with that sha256 is refused (one entry per such file, with
    its name and reason)."""
    by_sha: dict[str, list[Review]] = {}
    for rv in reviews:
        by_sha.setdefault(rv.sha256, []).append(rv)
    missing: list[dict[str, str | None]] = []
    unreadable: list[dict[str, str | None]] = []
    for rid, name in sorted(expected.items()):
        files = by_sha.get(rid)
        if not files:
            missing.append({"review_id": rid, "review_file": name})
        elif all(rv.refused for rv in files):
            unreadable += [{"review_id": rid, "review_file": rv.path.name, "reason": _reason(rv)} for rv in files]
    return missing, unreadable


def _reason(rv: Review) -> str:
    r = rv.refused or ""
    return r.removeprefix("refused: ")


def unreadable_lines(unreadable: Sequence[dict[str, str | None]]) -> list[str]:
    """AC-11-68 Present but refused: one line per file, never with the restore text."""
    return [f"{u['review_file']} is present but the gate refuses it ({u['reason']}): {KEEP_MSG}" for u in unreadable]


class ReviewFileMissing(ValueError):
    """AC-11-68 Refusal: a review file the database knows is missing from the draft folder, or (#383) present but
    refused by the gate."""

    def __init__(self, missing: list[dict[str, str | None]], unreadable: Sequence[dict[str, str | None]] = ()):
        self.missing = missing
        self.unreadable = list(unreadable)
        super().__init__(refusal_message(missing, self.unreadable))


class DeliveredModelMissing(ValueError):
    """#373 (AC-11-76 Missing model): a name correction applies to a pending dish but its delivered-name draft model
    is missing; `sheet` writes nothing."""


class ReviewFileRefused(ValueError):
    """AC-11-83 Sheet command: a refused review file or a refused current sheet; `sheet` writes nothing."""

    def __init__(self, refused: Sequence[Review]):
        self.refused = list(refused)
        super().__init__("; ".join(
            f"{rv.path.name}: {rv.refused}; {FIX_FILE_UNSCANNABLE_MSG if rv.unscannable else FIX_FILE_MSG}"
            for rv in self.refused) + "; nothing was written")


def refusal_message(missing: list[dict[str, str | None]], unreadable: Sequence[dict[str, str | None]] = ()) -> str:
    """AC-11-68 Refusal and Present but refused: the restore line for the missing ids (if any), then one line per
    present-but-refused file; one line each, so the restore text never shares a line with a refused file."""
    lines: list[str] = []
    if missing:
        listed = "; ".join(f"{m['review_id']} ({m['review_file'] or 'an owner_review approval without verdict rows'})"
                           for m in missing)
        lines.append(f"{REFUSED}: {len(missing)} review file(s) the database knows are not in the draft folder: "
                     f"{listed}. Nothing was written: {RESTORE_MSG}")
    if unreadable:
        ids = ", ".join(sorted({str(u["review_id"]) for u in unreadable}))
        lines.append(f"{UNREADABLE}: review file(s) the database knows are in the draft folder but refused by the "
                     f"gate (review id(s) {ids}). Nothing was written.")
        lines += unreadable_lines(unreadable)
    return "\n".join(lines)


def _state_from_drafts_file(path: Path) -> State | None:
    if not path.exists():
        return None
    with path.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        rows = list(reader)
        has_removed = REMOVED_COLUMN in (reader.fieldnames or [])
    dishes = [{"dish_id": r["dish_id"], "label_version": r["label_version"], "draft_sha256": r["draft_sha256"],
               "is_structure_known": r.get("is_structure_known") == "True", "country_ok": _country_ok(r),
               "is_common": r.get("is_common") == "True"} for r in rows]
    flagged = {r["dish_id"]: ["(flagged when the sheet was written)"] for r in rows if r.get("flagged") == "True"}
    approved = {r["dish_id"] for r in rows if r.get("owner_approved") == "True"}
    removed = {r["dish_id"]: r[REMOVED_COLUMN] for r in rows if has_removed and r.get(REMOVED_COLUMN)}
    return State(dishes, flagged, approved, removed=removed, removed_unknown=not has_removed)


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
    # dish ids whose row showed the owner no label-composition flag: a `picked_as` that does not name `flagged` and,
    # when the file has a `label_warn` column, a blank value there (no `label_warn` column: every such row)
    shown_unflagged: set[str] = field(default_factory=set)
    # #335 (AC-11-77): dish_id -> the removed_by_rule text its row showed; None when the file has no such column
    shown_removed: dict[str, str] | None = None
    # #384 (AC-11-83 Wrong rows still block): what a refused file still blocks, from a lenient scan of its rows whose
    # verdict trims and lower-cases to `wrong`: (dish_id, hash) when the hash cell trims and lower-cases to 64 hex,
    # else the dish at every hash; `unscannable` when the scan cannot tell which dishes the file marks `wrong`
    blocking_wrong: set[tuple[str, str]] = field(default_factory=set)
    blocking_any_hash: set[str] = field(default_factory=set)
    wrong_blocking: int = 0
    unscannable: bool = False
    # #390 (AC-11-88 Recording): (dish_id, marked hash or None for "any hash") of each scanned `wrong` row, in file
    # order; recorded in raw.composition_refused_wrongs only when the file can be scanned
    wrong_rows: list[tuple[str, str | None]] = field(default_factory=list)


def _scan_refused(rv: Review, fieldnames: Sequence[str] | None, rows: Sequence[dict[str, Any]]) -> None:
    """AC-11-83: fill what the refused file `rv` still blocks. Its rows never approve; they only block. Cannot scan
    (fail closed: the gate then writes no approval at all): a header without `dish_id` or `verdict`, or a `wrong` row
    with a blank dish_id."""
    if "dish_id" not in (fieldnames or []) or "verdict" not in (fieldnames or []):
        rv.unscannable = True
        return
    for r in rows:
        if (r.get("verdict") or "").strip().lower() != "wrong":
            continue
        dish_id = (r.get("dish_id") or "").strip()
        if not dish_id:
            rv.unscannable = True
            continue
        rv.wrong_blocking += 1
        h = (r.get("draft_sha256") or "").strip().lower()
        if HEX64.fullmatch(h):
            rv.blocking_wrong.add((dish_id, h))
            rv.wrong_rows.append((dish_id, h))
        else:
            rv.blocking_any_hash.add(dish_id)
            rv.wrong_rows.append((dish_id, None))


def _scan_refused_bytes(rv: Review, data: bytes) -> None:
    """AC-11-83: the lenient scan of a refused REVIEW_GLOB file; not UTF-8 = cannot scan."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        rv.unscannable = True
        return
    lines = [ln for ln in text.splitlines(keepends=True) if not ln.lstrip().startswith("#")]
    reader = csv.DictReader(io.StringIO("".join(lines)))
    rows = list(reader)
    _scan_refused(rv, reader.fieldnames, rows)


def _shown_unflagged(r: dict[str, Any], has_label_warn: bool) -> bool:
    """True when the row showed the owner no label-composition flag (AC-11-56 Owner review): its `picked_as` does not
    name `flagged` and, when the file has a `label_warn` column, that value is blank. A file without `label_warn`
    (or without `picked_as`) gives no evidence the flag was shown, so such a row counts as shown without one."""
    groups = {g.strip() for g in (r.get("picked_as") or "").split(";")}
    if GROUP_FLAGGED in groups:
        return False
    return not has_label_warn or not (r.get("label_warn") or "").strip()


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
    64 lowercase hex and every verdict ok or wrong. review id = the file's sha256. A refused file keeps no row; what
    it still blocks comes from a lenient scan (#384, AC-11-83)."""
    rv = Review(Path(path))
    data = rv.path.read_bytes()
    rv.sha256 = hashlib.sha256(data).hexdigest()
    _read_review_strict(rv, data, check_git)
    if rv.refused:
        rv.rows = {}  # [safety] a refused file's row never approves and is never recorded (AC-11-83)
        _scan_refused_bytes(rv, data)
    return rv


def _read_review_strict(rv: Review, data: bytes, check_git: bool) -> None:
    """The strict reading of AC-11-56 Owner review; sets `rv.refused` on the first refusal reason."""
    if check_git:
        try:
            tracked = _git_would_track(rv.path)
        except OSError:  # no git binary: cannot tell whether git ignores the path, so fail closed
            rv.refused = "refused: git is not available to check that the review file's path is git-ignored"
            return
        if tracked:
            rv.refused = "refused: the review file is at a path git does not ignore (it would be committed)"
            return
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        rv.refused = "refused: the review file is not UTF-8 text (save it as UTF-8 CSV)"
        return
    lines = [ln for ln in text.splitlines(keepends=True) if not ln.lstrip().startswith("#")]
    reader = csv.DictReader(io.StringIO("".join(lines)))
    missing = [c for c in REVIEW_COLUMNS if c not in (reader.fieldnames or [])]
    if missing:
        rv.refused = f"refused: the review file lacks the column(s) {', '.join(missing)}"
        return
    rows: dict[str, tuple[str, str]] = {}
    has_label_warn = "label_warn" in (reader.fieldnames or [])
    if REMOVED_COLUMN in (reader.fieldnames or []):
        rv.shown_removed = {}
    for r in reader:
        dish_id = (r.get("dish_id") or "").strip()
        h = r.get("draft_sha256") or ""
        verdict = (r.get("verdict") or "").strip()
        if _shown_unflagged(r, has_label_warn):
            rv.shown_unflagged.add(dish_id)
        if rv.shown_removed is not None:
            rv.shown_removed[dish_id] = r.get(REMOVED_COLUMN) or ""
        if not dish_id or dish_id in rows:
            rv.refused = "refused: the review file needs exactly one row per dish_id"
            return
        if not HEX64.fullmatch(h):
            rv.refused = "refused: a draft_sha256 is not 64 lowercase hex characters"
            return
        if verdict not in VERDICTS:
            rv.refused = "refused: a verdict is not `ok` or `wrong`"
            return
        rows[dish_id] = (h, verdict)
    rv.rows = rows


def review_files(draft_dir: Path) -> list[Path]:
    """Every owner review file in the draft folder (REVIEW_GLOB), by name (AC-11-56 Owner review, #355)."""
    return sorted(p for p in Path(draft_dir).glob(REVIEW_GLOB) if p.is_file())


def has_reviews_or_sheet(draft_dir: Path) -> bool:
    """True when the draft folder holds a sheet or an owner review file: there is something to gate."""
    return (Path(draft_dir) / SHEET_FILE).exists() or bool(review_files(draft_dir))


def _reviews_in(draft_dir: Path) -> list[Review]:
    return [read_review(p) for p in review_files(draft_dir)]


def _sheet_review(path: Path, sheet: list[dict[str, str]]) -> Review:
    """The marked current sheet as a review file (AC-11-56 Next sheet: this sheet is a review file once marked): its
    rows marked `ok` or `wrong` (case-insensitive); an unmarked row decides nothing. Refused (no per-dish decision
    from it) when a dish_id is blank or appears twice, or a marked row's draft_sha256 is not 64 lowercase hex; a
    refused sheet's `wrong` rows still block (#384, AC-11-83)."""
    rv = _sheet_review_strict(path, sheet)
    if rv.refused:
        rv.rows = {}  # [safety] a refused sheet's row never approves and is never recorded (AC-11-83)
        _scan_refused(rv, list(sheet[0].keys()) if sheet else [], sheet)
    return rv


def read_current_sheet(path: Path) -> tuple[list[dict[str, str]], Review]:
    """(rows, review) of the current sheet. #392 (AC-11-83 Refused file, Cannot scan): a sheet that is not UTF-8 is a
    refused file that cannot be scanned (no rows), not a traceback."""
    path = Path(path)
    try:
        sheet = read_sheet(path)
    except UnicodeDecodeError:
        return [], Review(path, sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                          refused="refused: the sheet is not UTF-8 text (save it as UTF-8 CSV)", unscannable=True)
    return sheet, _sheet_review(path, sheet)


def folder_reviews(draft_dir: Path) -> list[Review]:
    """Every REVIEW_GLOB file and the current sheet of the draft folder, read as the gate reads them (AC-11-68)."""
    d = Path(draft_dir)
    sheet_path = d / SHEET_FILE
    return [*_reviews_in(d), *([read_current_sheet(sheet_path)[1]] if sheet_path.is_file() else [])]


def _refused_entry(rv: Review) -> dict[str, Any]:
    """AC-11-83 Messages: the run report's fields of a refused file."""
    return {"status": "refused", "reason": rv.refused, "review_id": rv.sha256, "wrong_blocking": rv.wrong_blocking,
            "unscannable": rv.unscannable}


def _sheet_review_strict(path: Path, sheet: list[dict[str, str]]) -> Review:
    rv = Review(Path(path), sha256=hashlib.sha256(Path(path).read_bytes()).hexdigest())
    seen: set[str] = set()
    has_label_warn = bool(sheet) and "label_warn" in sheet[0]
    if sheet and REMOVED_COLUMN in sheet[0]:
        rv.shown_removed = {}
    for r in sheet:
        dish_id = (r.get("dish_id") or "").strip()
        if not dish_id or dish_id in seen:
            rv.refused = "refused: the sheet needs exactly one row per dish_id"
            rv.rows = {}
            return rv
        seen.add(dish_id)
        if _shown_unflagged(r, has_label_warn):
            rv.shown_unflagged.add(dish_id)
        if rv.shown_removed is not None:
            rv.shown_removed[dish_id] = r.get(REMOVED_COLUMN) or ""
        verdict = (r.get("verdict") or "").strip().lower()
        if verdict not in VERDICTS:
            continue
        h = r.get("draft_sha256") or ""
        if not HEX64.fullmatch(h):
            rv.refused = "refused: a marked row's draft_sha256 is not 64 lowercase hex characters"
            rv.rows = {}
            return rv
        rv.rows[dish_id] = (h, verdict)
    return rv


def _wrong_hashes(reviews: Sequence[Review], st: State) -> set[tuple[str, str]]:
    """(dish_id, draft_sha256) of every `wrong` row of the readable review files: an `ok` on the same dish and hash in
    any file approves nothing (AC-11-56 Owner review). #384 (AC-11-83): plus what each refused file still blocks: its
    scanned `wrong` (dish, hash) pairs, and a dish whose `wrong` row had a blank or malformed hash at its current hash
    (so at every hash this run: approvals are only ever on the current hash)."""
    out = {(dish_id, h) for rv in reviews if rv.refused is None
           for dish_id, (h, verdict) in rv.rows.items() if verdict == "wrong"}
    by_id = st.by_id
    for rv in reviews:
        if rv.refused:
            out |= rv.blocking_wrong
            out |= {(i, by_id[i]["draft_sha256"]) for i in rv.blocking_any_hash if i in by_id}
    return out


def _owner_ok(st: State, dish_id: str, h: str, verdict: str) -> bool:
    """A per-dish approval: `ok` on exactly the current draft_sha256 of a pending dish that can switch."""
    d = st.by_id.get(dish_id)
    return verdict == "ok" and d is not None and h == d["draft_sha256"] and st.eligible(dish_id)


def _flagged_since_review(st: State, rv: Review, dish_id: str) -> bool:
    """[safety] The dish is flagged by the label-composition check now, but the row the owner marked showed no flag
    (e.g. its version_note changed after the review without changing its draft_sha256): the owner's `ok` did not see
    the warning, so it approves nothing; the dish goes onto the next sheet as `flagged`."""
    return dish_id in st.flagged and dish_id in rv.shown_unflagged


def _removed_since_review(st: State, rv: Review, dish_id: str) -> bool:
    """[safety] #335 (AC-11-77): the dish is a removal dish now, but the row the owner marked did not show its current
    removed_by_rule text exactly (a file without the column, or other text, e.g. an `ok` given before an exception or
    a retired name kept an ingredient out without changing the draft_sha256): the `ok` approves nothing and the dish
    goes onto the next sheet as `removed_add`."""
    if dish_id not in st.removed:
        return False
    return rv.shown_removed is None or rv.shown_removed.get(dish_id) != st.removed[dish_id]


def _approves(st: State, rv: Review, wrong_h: set[tuple[str, str]], dish_id: str, h: str, verdict: str) -> bool:
    """The Owner review rule (AC-11-56, #355): an `ok` on the current hash of an eligible pending dish, that no review
    file marks `wrong` on that hash, and whose row did not hide a flag the dish has now nor a removal other than the
    one it has now (AC-11-77)."""
    return ((dish_id, h) not in wrong_h and not _flagged_since_review(st, rv, dish_id)
            and not _removed_since_review(st, rv, dish_id) and _owner_ok(st, dish_id, h, verdict))


# ---------------------------------------------------------------- groups of a sheet

@dataclass
class Groups:
    commons: set[str]
    pool: list[str]  # dish ids the sample is drawn from
    changed: set[str]
    wrong: set[str]
    flagged: set[str]  # group (3) flagged: flagged pending dishes, not commons, without an approval
    approved: set[str]  # approved per dish: a loaded owner_review row or an `ok` in the review file on this draft
    # #335 (AC-11-77): removal dishes (non-blank removed_by_rule) without an approval, commons included, any sheet
    removed: set[str] = field(default_factory=set)

    @property
    def per_dish(self) -> set[str]:
        return self.changed | self.wrong | self.flagged | self.removed

    def required(self) -> set[str]:
        """The uncapped groups (AC-11-77): the commons, `changed_draft` and `wrong_fixed`. The capped groups
        (`removed_add`, `flagged`) are not required rows."""
        return self.commons | self.changed | self.wrong

    def capped_waiting(self) -> tuple[set[str], set[str]]:
        """(removal dishes, flagged dishes that are not removal dishes) waiting for a per-dish review, not commons: a
        dish in both groups counts once, as a removal dish (AC-11-77)."""
        removal = self.removed - self.commons
        return removal, self.flagged - removal


def groups(st: State, reviews: Sequence[Review]) -> Groups:
    """The groups of AC-11-56 (#355): sheet 1 without a review file, the next sheet with any. Approved: a loaded
    `owner_review` row on the current draft, or an `ok` on the current hash in any review file that no file marks
    `wrong` and whose loaded approval of that draft, if any, AC-11-67 Later wrong does not void (#409, AC-11-102).
    `wrong_fixed`: every dish of a `wrong` row, whatever its hash, or of a voided approval, unless approved since.
    `changed_draft`: a reviewed dish whose reviewed hash differs from its current draft. `flagged`: flagged
    non-common pending dishes. `removed` (#335, AC-11-77): removal dishes without an approval, on sheet 1 too; never
    in the sample pool."""
    by_id = st.by_id
    readable = [rv for rv in reviews if rv.refused is None]
    # #334 (AC-11-67 Block (1), (2)): a `wrong` row in the database counts as one in a review file
    # #384 (AC-11-83): a refused file's `wrong` rows count too
    wrong_h = _wrong_hashes(reviews, st) | st.wrong_db
    approved = {i for i in st.owner_approved if i in by_id and (i, by_id[i]["draft_sha256"]) not in wrong_h}
    changed: set[str] = set()
    wrong: set[str] = {dish_id for dish_id, _ in st.wrong_db if dish_id in by_id}
    # #409 (AC-11-102 [safety]): a voided approval means a later `wrong` of the dish exists: it goes on as wrong_fixed
    wrong |= {i for i in by_id if st.voided(i)}
    for rv in readable:
        for dish_id, (h, verdict) in rv.rows.items():
            if dish_id not in by_id:
                continue
            if verdict == "wrong":
                wrong.add(dish_id)
            elif _approves(st, rv, wrong_h, dish_id, h, verdict) and not st.voided(dish_id):
                # AC-11-102: an `ok` on the hash of a voided loaded approval is that approval: not approved
                approved.add(dish_id)
            elif h != by_id[dish_id]["draft_sha256"]:
                changed.add(dish_id)
    commons = {d["dish_id"] for d in st.dishes if d["is_common"]} - approved
    flagged = set()
    if reviews:
        flagged = {i for i in st.flagged if i in by_id and not by_id[i]["is_common"]} - approved
    removed = {i for i in st.removed if i in by_id} - approved  # on every sheet (AC-11-77)
    wrong -= approved
    changed -= approved | wrong
    leave_out = commons | approved | changed | wrong | flagged | set(st.flagged) | set(st.removed)
    pool = [d["dish_id"] for d in st.dishes if d["dish_id"] not in leave_out and not d["is_common"]]
    return Groups(commons, pool, changed, wrong, flagged, approved, removed)


# ---------------------------------------------------------------- the sheet

def capped_order(ids: set[str] | Sequence[str], by_id: dict[str, dict[str, Any]], slots: int) -> list[str]:
    """AC-11-77 Capped order (#373): the waiting dishes of one capped group that fill `slots` free slots. With
    s = min(slots, waiting dishes): first up to floor(s / 5) famous dishes (country_code in FAMOUS_COUNTRIES, highest
    pop_global, ties by dish_id), then the dishes of ASIAN_REGIONS with country_code CN, then the other Asian dishes,
    then the rest, each part by ascending dish_id; a part that runs out leaves its slots to the next. No seed."""
    ids = sorted(set(ids))
    s = max(0, min(slots, len(ids)))
    if s == 0:
        return []

    def country(i: str) -> str:
        return (by_id[i].get("country_code") or "").strip().upper()

    famous = sorted((i for i in ids if country(i) in FAMOUS_COUNTRIES),
                    key=lambda i: (-float(by_id[i].get("pop_global") or 0), i))[:s // 5]
    rest = [i for i in ids if i not in famous]
    asian = [i for i in rest if by_id[i].get("region") in ASIAN_REGIONS]
    cn = [i for i in asian if country(i) == CHINA_COUNTRY]
    other_asian = [i for i in asian if country(i) != CHINA_COUNTRY]
    others = [i for i in rest if by_id[i].get("region") not in ASIAN_REGIONS]
    return [*famous, *cn, *other_asian, *others][:s]


def write_sheet(url: str, draft_dir: Path, seed: int = DEFAULT_SEED, max_rows: int = SHEET_MAX_ROWS) -> Path:
    """Write the spot-check sheet and the drafts file into draft_dir; return the sheet path."""
    path, _ = _write_sheet(url, Path(draft_dir), seed, max_rows)
    return path


def _write_sheet(url: str, draft_dir: Path, seed: int,
                 max_rows: int = SHEET_MAX_ROWS) -> tuple[Path, dict[str, Any]]:
    if max_rows < 1:
        raise ValueError(f"--max-rows must be at least 1 (got {max_rows})")
    lex = lx.load_lexicon()
    st = state_from_db(url)
    if st.delivered_model_missing:  # [safety] #373 (AC-11-76 Missing model): write no sheet
        raise DeliveredModelMissing(DELIVERED_MODEL_MISSING_MSG)
    # AC-11-68 Refusal: with a sheet or a review file in the folder, an expected review id no file has stops the
    # command before anything is written; so does one whose every file the gate refuses (#383, Present but refused)
    if has_reviews_or_sheet(draft_dir):
        missing, unreadable = review_id_states(st.expected_ids, folder_reviews(draft_dir))
        if missing or unreadable:
            raise ReviewFileMissing(missing, unreadable)
    reviews = _reviews_in(draft_dir)
    refused = [rv for rv in reviews if rv.refused]
    # #384 (AC-11-83 Sheet command): a refused current sheet is not overwritten either (its verdicts were never
    # recorded); a sheet that is not UTF-8 cannot be checked, so it is refused too (fail closed)
    sheet_path = draft_dir / SHEET_FILE
    if sheet_path.is_file():
        try:
            current = _sheet_review(sheet_path, read_sheet(sheet_path))
        except UnicodeDecodeError:
            current = Review(sheet_path, refused="refused: the sheet is not UTF-8 text", unscannable=True)
        if current.refused:
            refused.append(current)
    if refused:
        raise ReviewFileRefused(refused)
    g = groups(st, reviews)
    by_id = st.by_id
    pool = [{"dish_id": i, "region": by_id[i]["region"], "pop_global": by_id[i]["pop_global"]} for i in g.pool]
    sampled = {c["dish_id"] for c in sample_rows(pool, SAMPLE_SIZE, seed)}
    asian_in_pool = sum(1 for c in pool if c["region"] in ASIAN_REGIONS)
    # AC-11-77 sheet size: the uncapped groups and the sample are never cut; the capped groups fill the free slots up
    # to max_rows, removal dishes first, then flagged dishes, each in the capped order (a dish in both counts once)
    base = g.required() | sampled
    free = max(0, max_rows - len(base))
    removal, flagged_only = g.capped_waiting()
    capped_removal = capped_order(removal - base, by_id, free)
    capped = [*capped_removal, *capped_order(flagged_only - base, by_id, free - len(capped_removal))]
    on_sheet = base | set(capped)
    removal_on, flagged_on = removal & on_sheet, flagged_only & on_sheet

    def picked_as(dish_id: str) -> str:
        return "; ".join(k for k, ok in ((GROUP_REMOVED, dish_id in g.removed),
                                         (GROUP_COMMON, dish_id in g.commons), (GROUP_SAMPLE, dish_id in sampled),
                                         (GROUP_CHANGED, dish_id in g.changed), (GROUP_WRONG, dish_id in g.wrong),
                                         (GROUP_FLAGGED, dish_id in g.flagged)) if ok)

    def order(d: dict[str, Any]) -> tuple[int, str]:
        i = d["dish_id"]
        return (0 if i in g.removed else 1 if i in g.flagged else 2, i)

    chosen = sorted((d for d in st.dishes if d["dish_id"] in on_sheet), key=order)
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
            REMOVED_COLUMN: st.removed.get(d["dish_id"], ""),
            **{rule: st.statuses.get(d["dish_id"], {}).get(rule, "") for rule in RULES},
            "draft_sha256": d["draft_sha256"], "verdict": "", "note": "",
        })
    n_flagged = len(st.flagged)
    pre = [
        "# Spot check of the draft composition (issue #264, AC-11-56). Mark every row's verdict `ok` or `wrong`.",
        "# wrong = any ingredient relevant to one of the 13 rules is missed or wrongly added (AC-11-56 Verdict):",
        "# (a) missed: the dish as commonly made contains an ingredient of one of the 13 rules (a term or a hidden "
        "form) that its draft does not show, or its canonical name, label or version_note names an ingredient its "
        "draft lacks;",
        "# (b) wrongly added: the draft shows an ingredient of one of the 13 rules that the dish as its texts describe "
        "it does not contain (e.g. wheat flour added to a batter stated as potato starch).",
    ]
    if not reviews:
        pre += [
            f"# {n_flagged} pending dishes are flagged by the label-composition check: they are excluded from this "
            "sheet's switch and stay hidden until a per-dish owner ok on their current draft.",
            f"# seed {seed}; {len(rows)} rows: {len(g.commons)} pending commons and {len(sampled)} sampled from "
            f"{len(pool)} unflagged pending dishes; {len(st.dishes)} pending dishes in all.",
        ]
    else:
        pre += [
            "# Next sheet: every row, whatever its group, is decided per dish (an ok on its unchanged draft approves "
            "that dish); the sheet-wide pass (zero wrong) also approves the unflagged pending dishes not on the sheet.",
            f"# Approved by the owner review files ({len(reviews)}): {len(g.approved)}; flagged pending dishes: "
            f"{n_flagged} (excluded from the sheet-wide switch).",
            f"# Groups on this sheet: common {len(g.commons)}, sample {len(sampled)}, changed_draft {len(g.changed)}, "
            f"wrong_fixed {len(g.wrong)}, removed_add {len(g.removed & on_sheet)}, "
            f"flagged {len(g.flagged & on_sheet)}; seed {seed}; {len(st.dishes)} pending dishes.",
        ]
    pre += [
        f"# Sheet size (AC-11-77): up to {max_rows} rows; the commons, changed_draft, wrong_fixed and sample rows are "
        "never cut; the removal and flagged dishes fill the free slots and each needs its own ok.",
        f"# Removal dishes (removed_add: removed_by_rule names an ingredient a rule kept out): {len(removal_on)} on "
        f"this sheet, {len(removal - on_sheet)} left for a later sheet.",
    ]
    if reviews:
        pre.append(f"# Flagged dishes waiting (flagged): {len(flagged_on)} on this sheet, "
                   f"{len(flagged_only - on_sheet)} left for a later sheet.")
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
                         REMOVED_COLUMN: st.removed.get(d["dish_id"], ""),
                         "owner_approved": str(d["dish_id"] in st.owner_approved),
                         "required": str(d["dish_id"] in required)})
    counts = {"pending": len(st.dishes), "sheet_rows": len(rows), "commons": len(g.commons), "flagged": n_flagged,
              "sampled": len(sampled), "changed_draft": len(g.changed), "wrong_fixed": len(g.wrong),
              "flagged_rows": len(g.flagged & on_sheet), "flagged_left": len(flagged_only - on_sheet),
              "removed_rows": len(g.removed & on_sheet), "removed_left": len(removal - on_sheet),
              "max_rows": max_rows, "free_slots": free, "owner_approved": len(g.approved), "next_sheet": bool(reviews),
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


# ---------------------------------------------------------------- waiting counts (AC-11-77)

def _waiting(st: State, reviews: Sequence[Review], sheet_ids: set[str]) -> dict[str, int]:
    """Counts only: the removal dishes and the flagged dishes (not commons) waiting for a per-dish review (no loaded
    `owner_review` row and no `ok` in a review file on the current draft), and how many of each are not on the current
    sheet. A dish in both groups counts once, as a removal dish."""
    g = groups(st, reviews)
    removal, _ = g.capped_waiting()
    by_id = st.by_id
    # every flagged pending dish counts, on sheet 1 too (where the flagged group is not drawn)
    flagged = {i for i in st.flagged if i in by_id and not by_id[i]["is_common"]} - g.approved - removal
    return {"removal_waiting": len(removal), "removal_not_on_sheet": len(removal - sheet_ids),
            "flagged_waiting": len(flagged), "flagged_not_on_sheet": len(flagged - sheet_ids)}


def waiting_lines(w: dict[str, int]) -> list[str]:
    """The waiting counts of AC-11-77 as two lines (status and the run report); 0 is printed."""
    return [f"removal dishes waiting for a per-dish review: {w['removal_waiting']:,}; not on the current sheet: "
            f"{w['removal_not_on_sheet']:,}",
            f"flagged dishes waiting for a per-dish review: {w['flagged_waiting']:,}; not on the current sheet: "
            f"{w['flagged_not_on_sheet']:,}"]


def waiting_counts(conn, draft_dir: Path) -> dict[str, int] | None:
    """AC-11-77 waiting counts for the run report, from the current database and the draft folder (its review files
    and current sheet); None before the draft models exist."""
    if conn.execute("select to_regclass('intermediate.int_composition_draft')").fetchone()[0] is None:
        return None
    st = state_from_connection(conn)
    draft_dir = Path(draft_dir)
    sheet_path = draft_dir / SHEET_FILE
    sheet, sheet_review = read_current_sheet(sheet_path) if sheet_path.exists() else ([], None)
    # #388: the marked current sheet counts as a review, as in the gate (and so in `status`)
    reviews = [*_reviews_in(draft_dir), *([sheet_review] if sheet_review is not None else [])]
    return _waiting(st, reviews, {r.get("dish_id", "") for r in sheet})


# ---------------------------------------------------------------- the gate

def _row(d: dict[str, Any], kind: str, review_id: str, approved_at: str) -> dict[str, Any]:
    return {"dish_id": d["dish_id"], "label_version": d["label_version"], "draft_sha256": d["draft_sha256"],
            "sheet_sha256": review_id, "approved_at": approved_at, "approval_kind": kind, "review_id": review_id}


def _verdict_rows(decided: Sequence[Review], recorded_at: str) -> list[dict[str, Any]]:
    """AC-11-67 Recording: one row per row marked `ok` or `wrong` of every readable review file and of the marked
    current sheet (verdicts lower case), whatever its group, hash or dish."""
    return [{"dish_id": dish_id, "draft_sha256": h, "verdict": verdict, "review_id": rv.sha256,
             "review_file": rv.path.name, "recorded_at": recorded_at, "source": SOURCE}
            for rv in decided if rv.refused is None for dish_id, (h, verdict) in sorted(rv.rows.items())]


def _refused_wrong_rows(decided: Sequence[Review], recorded_at: str) -> list[dict[str, Any]]:
    """#390 (AC-11-88 Recording): one row per `wrong` row (trimmed, lower-cased) of every refused file that the gate
    can scan, with its marked hash (blank = "any hash"); a file that cannot be scanned records nothing. One row per
    key (dish_id, refused file, marked hash)."""
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str | None]] = set()
    for rv in decided:
        if not rv.refused or rv.unscannable:
            continue
        for dish_id, h in rv.wrong_rows:
            if (dish_id, rv.sha256, h) in seen:
                continue
            seen.add((dish_id, rv.sha256, h))
            out.append({"dish_id": dish_id, "marked_sha256": h, "refused_file_sha256": rv.sha256,
                        "review_file": rv.path.name, "refusal_reason": rv.refused, "recorded_at": recorded_at,
                        "source": SOURCE})
    return out


def gate(draft_dir: Path, database_url: str | None = None) -> tuple[list[dict[str, Any]], Step]:
    """Approval rows for raw.composition_draft_approvals (AC-11-56, #355); see gate_with_verdicts."""
    approvals, _, step = gate_with_verdicts(draft_dir, database_url)
    return approvals, step


def gate_with_verdicts(draft_dir: Path, database_url: str | None = None
                       ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], Step]:
    """(approval rows, verdict rows, step); see gate_all."""
    approvals, verdicts, _, step = gate_all(draft_dir, database_url)
    return approvals, verdicts, step


def gate_all(draft_dir: Path, database_url: str | None = None
             ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], Step]:
    """(approval rows, verdict rows, refused wrong rows, step). Refused wrong rows (REFUSED_WRONGS_COLUMNS, #390,
    AC-11-88 Recording) go to raw.composition_refused_wrongs; a blocking row there blocks like a `wrong` verdict.
    Verdict rows (VERDICT_COLUMNS, AC-11-67 Recording) go to raw.composition_owner_reviews; a `wrong` row
    there blocks like one in a review file.

    #334 (AC-11-68): with `database_url`, a sheet or review file in the folder and a readable database, an expected
    review id no file in the folder has refuses the whole gate: no approval and no verdict row, status REFUSED and
    the missing ids in `notes["missing_review_files"]`. With nothing to gate, `notes` counts the expected ids not
    checked.

    Approval rows (AC-11-56, #355):

    `owner_review` rows, per dish (the Owner review rule): every `ok` row of every owner review file (REVIEW_GLOB) and
    of the marked current sheet whose draft_sha256 equals the dish's current draft, of a pending dish with a known
    structure and a country, and whose hash no review file (nor the sheet) marks `wrong` for that dish; whatever the
    row's group, whether or not the dish is flagged, and whether or not the sheet-wide pass passes; a removal dish
    (#335, AC-11-77) only when the row showed its current removed_by_rule exactly. Counts per file in
    `notes["review_files"]`, the waiting counts of AC-11-77 in `notes["waiting"]`. `sheet` rows: after a complete,
    unchanged sheet with every row of the uncapped groups and zero `wrong` (the sheet-wide pass), every pending dish
    not on the sheet that is neither flagged nor a removal dish, whose draft is the one the sheet was written for,
    with a known structure and a country, and no `wrong` on its current hash. Under one key (dish_id, review_id) an
    `owner_review` row wins over a `sheet` row. The drafts and the label-composition check are read and run on the
    current database (`database_url`).

    [safety] #420 (AC-11-104): without the database state (no `database_url`, or the draft read raised a psycopg
    error) and with a sheet or review file in the folder, the gate approves nothing: no approval row of either kind,
    status DATABASE_REQUIRED (also over REVIEW_FILE_REFUSED), the DATABASE_REQUIRED_MSG line in the notes and printed,
    no waiting counts; the verdict rows and refused-wrong rows are still returned, and each refused file is still in
    `notes["review_files"]`. drafts.csv is never read then. AC-11-68 Refusal (expected ids readable) is checked first
    and wins. With `database_url`, `notes["draft_read_stops_run"]` tells the caller whether the run must stop
    (AC-11-104 (f)): False only in the not-built-yet carve-out, when the draft read failed with an undefined-table
    error naming one of DRAFT_MODELS (`missing_draft_model`) or an undefined-column error the catalog confirms on one
    of them (`missing_draft_column`), and the expected-id read did not fail. The carve-out's status is
    DRAFT_NOT_BUILT (instead of DATABASE_REQUIRED) with its `draft_not_built_line` in the notes and printed; it too
    writes no approval row."""
    draft_dir = Path(draft_dir)
    sheet_path = draft_dir / SHEET_FILE
    paths = review_files(draft_dir)
    to_gate = sheet_path.exists() or bool(paths)
    notes: dict[str, Any] = {}
    st: State | None = None
    read_error: BaseException | None = None  # #420 (AC-11-104 (f)): the failed draft read's error
    # #420 (AC-11-104 (f)): (draft model, missing column or None) when a failed draft read is the not-built-yet case
    not_built: tuple[str, str | None] | None = None
    expected_failed = False  # #420 (AC-11-104 (f)): the expected-id connection failed too
    # ---- every owner review file, then the marked current sheet (a review file once marked); read before the
    # expected-id check, which needs to know which files the gate refuses (#383, AC-11-68 Present but refused)
    reviews = [read_review(p) for p in paths]
    sheet, sheet_review = read_current_sheet(sheet_path) if sheet_path.exists() else ([], None)
    decided = [*reviews, *([sheet_review] if sheet_review is not None else [])]
    if database_url:
        import psycopg

        expected: dict[str, str | None] | None = None
        if to_gate:
            try:
                st = state_from_db(database_url)
                expected = st.expected_ids
            except psycopg.Error as e:  # [safety] AC-11-104: the gate then approves nothing (below)
                notes["database_unavailable"] = type(e).__name__
                read_error = e
                model = missing_draft_model(e)
                not_built = (model, None) if model else None
        if expected is None:
            try:
                with psycopg.connect(database_url, connect_timeout=CONNECT_TIMEOUT) as conn:
                    expected = expected_review_ids(conn)
                    if read_error is not None and not_built is None:
                        # AC-11-104 (f) 42703: the catalog confirms the column is missing from a draft model
                        column = missing_draft_column(read_error, conn)
                        not_built = column if column else None
            except psycopg.Error as e:  # no database: `load` repeats the check (AC-11-68 Load)
                notes["database_unavailable"] = type(e).__name__
                expected_failed = True
        if expected is not None and not to_gate:  # AC-11-68 Nothing to gate (the weekly run): no check, no refusal
            notes["expected_review_ids_not_checked"] = len(expected)
        elif expected is not None:
            missing, unreadable = review_id_states(expected, decided)
            if missing or unreadable:
                # [safety] AC-11-68 Refusal / Present but refused: missing wins the status; both kinds are listed
                notes.update(status=REFUSED if missing else UNREADABLE, message=refusal_message(missing, unreadable))
                if missing:
                    notes["missing_review_files"] = missing
                if unreadable:
                    notes["unreadable_review_files"] = unreadable
                return [], [], [], Step(SOURCE, "composition_draft_gate", 0, 0, notes=notes)
            notes["expected_review_ids_found"] = len(expected)
    rows: list[dict[str, Any]] = []
    approved_at = datetime.now(UTC).isoformat(timespec="seconds")
    verdict_rows = _verdict_rows(decided, approved_at)
    notes["verdict_rows"] = len(verdict_rows)
    refused_rows = _refused_wrong_rows(decided, approved_at)
    notes["refused_wrong_rows"] = len(refused_rows)
    if to_gate and st is None:
        # [safety] #420 (AC-11-104 (a)-(e)): without the database state (no URL, or the draft read failed) the gate
        # writes no approval row of either kind and decides nothing from drafts.csv; the verdict and refused-wrong
        # rows are still staged, and each refused file is still reported (AC-11-83 Messages)
        refused_files = [rv for rv in decided if rv.refused]
        if refused_files:
            notes["review_files"] = {rv.path.name: _refused_entry(rv) for rv in refused_files}
        # AC-11-104 (f): with a URL, every failed draft read stops `run`, `stage` and `all`, except the not-built-yet
        # carve-out: an undefined table (42P01) or column (42703) of a draft model, with no other connection failure
        # in this gate. The carve-out is reported (status DRAFT_NOT_BUILT and its line), never swallowed.
        carve_out = bool(database_url and not_built and not expected_failed)
        if database_url:
            notes["draft_read_stops_run"] = not carve_out
        if carve_out and not_built:
            line = draft_not_built_line(*not_built)
            notes["draft_not_built"] = line
            print(line)
            notes["status"] = DRAFT_NOT_BUILT
        else:
            notes["database_required"] = DATABASE_REQUIRED_MSG
            print(DATABASE_REQUIRED_MSG)
            notes["status"] = DATABASE_REQUIRED
        return [], verdict_rows, refused_rows, Step(SOURCE, "composition_draft_gate", 0, 0, notes=notes)
    if st is None:
        # #420: reached only with nothing to gate (no sheet, no review file; AC-11-68 Nothing to gate), so `decided` is
        # empty and no approval row can follow; drafts.csv only gives this path its old statuses and counts
        st = _state_from_drafts_file(draft_dir / DRAFTS_FILE)

    def result(status: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], Step]:
        notes["status"] = status
        # one row per key (dish_id, review_id); an `owner_review` row wins (coordinator default 2026-12-27, #355)
        unique: dict[tuple[str, str], dict[str, Any]] = {}
        for r in rows:
            key = (r["dish_id"], r["review_id"])
            if key not in unique or (r["approval_kind"] == KIND_OWNER and unique[key]["approval_kind"] != KIND_OWNER):
                unique[key] = r
        out = list(unique.values())
        n_in = len(st.dishes) if st else 0
        return out, verdict_rows, refused_rows, Step(SOURCE, "composition_draft_gate", n_in, len(out), notes=notes)

    def early(status: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], Step]:
        # #392 finding 1 (AC-11-83 Messages, No sheet-wide approval): an early return (no approval row) still reports
        # each refused file, and the gate's status is then `review_file_refused`
        refused_early = [rv for rv in decided if rv.refused]
        if not refused_early:
            return result(status)
        notes["review_files"] = {rv.path.name: _refused_entry(rv) for rv in refused_early}
        notes["sheet_wide"] = SHEET_WIDE_NOT_RUN_MSG
        notes["drafts"] = status
        return result(REVIEW_FILE_REFUSED)

    if st is None:
        return early("no_drafts")
    if st.delivered_model_missing:
        # [safety] #373 (AC-11-76 Missing model): a corrected name's removals are unknown; approve nothing
        notes["removed_unknown"] = DELIVERED_MODEL_MISSING_MSG
        print(DELIVERED_MODEL_MISSING_MSG)
        return early("removed_unknown_delivered_model_missing")
    if st.removed_unknown:
        # [safety] #335 (AC-11-77): a drafts.csv written before the removed_by_rule column cannot tell the removal
        # dishes apart (reached only with nothing to gate, #420); write a new sheet (`sheet`)
        return early("drafts_file_without_removed_by_rule")
    notes["not_approved_flagged"] = len(st.flagged)
    notes["not_approved_removal"] = len(st.removed)
    # #388 (AC-11-77 Waiting count): the marked current sheet counts as a review, as in the run report
    notes["waiting"] = _waiting(st, decided, {r.get("dish_id", "") for r in sheet})
    by_id = st.by_id

    # ---- per-dish approvals; a `wrong` row in the database blocks too (#334, AC-11-67 Block (1))
    # #384 (AC-11-83 Wrong rows still block): a refused file's or refused sheet's `wrong` rows block too
    wrong_h = _wrong_hashes(decided, st) | st.wrong_db
    per_file: dict[str, dict[str, Any]] = {}
    for rv in decided:
        if rv.refused:
            per_file[rv.path.name] = _refused_entry(rv)
            continue
        counts = {"approved": 0, "changed_since_review": 0, "wrong": 0, "blocked_by_wrong": 0,
                  "flagged_since_review": 0, "removed_since_review": 0, "not_eligible": 0, "refused": 0}
        for dish_id, (h, verdict) in sorted(rv.rows.items()):
            d = by_id.get(dish_id)
            if verdict == "wrong":
                counts["wrong"] += 1
            elif d is not None and h != d["draft_sha256"]:
                counts["changed_since_review"] += 1
            elif (dish_id, h) in wrong_h:
                counts["blocked_by_wrong"] += 1
            elif _flagged_since_review(st, rv, dish_id):
                counts["flagged_since_review"] += 1
            elif verdict == "ok" and _removed_since_review(st, rv, dish_id):
                counts["removed_since_review"] += 1
            elif _approves(st, rv, wrong_h, dish_id, h, verdict):
                counts["approved"] += 1
                rows.append(_row(d, KIND_OWNER, rv.sha256, approved_at))  # type: ignore[arg-type]
            else:
                counts["not_eligible"] += 1
        per_file[rv.path.name] = {"status": "read", "review_id": rv.sha256, **counts}
    if per_file:
        notes["review_files"] = per_file

    # ---- #384 (AC-11-83): a refused file in the folder stops the sheet-wide pass; one that cannot be scanned stops
    # every approval of this run (it is unknown which dishes it marks `wrong`)
    refused = [rv for rv in decided if rv.refused]
    if refused:
        notes["sheet_wide"] = SHEET_WIDE_NOT_RUN_MSG
        if any(rv.unscannable for rv in refused):
            notes["approvals_withheld_unscannable"] = len(rows)
            rows.clear()
        return result(REVIEW_FILE_REFUSED)

    # ---- the sheet
    if not sheet_path.exists():
        return result("spot_check_missing" if not reviews else "owner_review_only")
    sheet_sha = hashlib.sha256(sheet_path.read_bytes()).hexdigest()
    verdicts = {r.get("dish_id", ""): (r.get("verdict") or "").strip().lower() for r in sheet}
    g = groups(st, reviews)
    # rows of group (3) and flagged rows: never counted as sampled rows of the unflagged group
    per_dish = {r.get("dish_id", "") for r in sheet
                if any(k in (r.get("picked_as") or "") for k in PER_DISH_GROUPS)} | g.per_dish
    per_dish |= {i for i in verdicts if i in st.flagged or i in st.removed}

    # ---- the sheet-wide pass (the unflagged group not on the sheet)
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
    # (#355) every dish on the sheet is decided per dish above, and a dish whose current draft any review file marks
    # `wrong` gets no `sheet` row
    snapshot = _snapshot_hashes(draft_dir / DRAFTS_FILE)
    structure_unknown = no_country = changed_since_sheet = marked_wrong = 0
    on_sheet = set(ids)
    for d in st.dishes:
        # [safety] a flagged or a removal dish (AC-11-77) never gets a `sheet` row, on the sheet or not
        if (d["dish_id"] in st.flagged or d["dish_id"] in st.removed or d["dish_id"] in per_dish
                or d["dish_id"] in on_sheet):
            continue
        if (d["dish_id"], d["draft_sha256"]) in wrong_h:
            marked_wrong += 1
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
                 not_approved_changed_since_sheet=changed_since_sheet, not_approved_marked_wrong=marked_wrong)
    return result("approved")


# ---------------------------------------------------------------- command line

def _at_least_one(v: str) -> int:
    n = int(v)
    if n < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return n


def refused_file_lines(notes: dict[str, Any]) -> list[str]:
    """#384 (AC-11-83 Messages): per refused file its name, reason and the number of `wrong` rows that block (or that
    it cannot be scanned), the fix-this-file line, then one line that the sheet-wide pass did not run. Empty when no
    file is refused."""
    lines: list[str] = []
    for name, per in (notes.get("review_files") or {}).items():
        if per.get("status") != "refused":
            continue
        blocks = (UNSCANNABLE_MSG if per.get("unscannable")
                  else f"{per.get('wrong_blocking', 0)} wrong row(s) in it block their dishes this run")
        fix = FIX_FILE_UNSCANNABLE_MSG if per.get("unscannable") else FIX_FILE_MSG
        lines += [f"{name}: {per.get('reason')}; {blocks}", f"{name}: {fix}"]
    if lines:
        lines.append(SHEET_WIDE_NOT_RUN_MSG)
    return lines


def _status(d: Path, database_url: str | None) -> int:
    """`status`: the gate's counts per review file; with a database also (AC-11-68 Status) every file's review id,
    each expected review id `found` or `missing` and the standing approvals on a `wrong` hash. Writes nothing."""
    _, _, step = gate_with_verdicts(d, database_url=database_url)
    print(f"gate: {step.notes.get('status')}; pending drafts {step.rows_in}; approvals {step.rows_out}; "
          f"flagged {step.notes.get('not_approved_flagged', 0)}")
    if step.notes.get("waiting") is not None:
        for line in waiting_lines(step.notes["waiting"]):
            print(line)
    bad = step.notes.get("status") in (REFUSED, UNREADABLE)
    if bad and step.notes.get("message"):
        print(step.notes["message"], file=sys.stderr)
    for name, counts in (step.notes.get("review_files") or {}).items():
        if counts.get("status") == "refused":
            bad = True
            continue
        print(f"{name}: " + ", ".join(f"{k} {v}" for k, v in counts.items() if k not in ("review_id", "status")))
    for line in refused_file_lines(step.notes):  # #384 (AC-11-83 Messages); status then exits 1
        print(line, file=sys.stderr)
    if not database_url:
        return 1 if bad else 0
    import psycopg

    with psycopg.connect(database_url, connect_timeout=CONNECT_TIMEOUT) as conn:
        expected = expected_review_ids(conn)
        standing = standing_approvals_on_wrong(conn)
        refused_counts = refused_wrong_counts(conn)
    found = folder_review_ids(d)
    for rid, name in sorted(found.items(), key=lambda kv: kv[1]):
        print(f"file {name}: review id {rid}")
    # #383 (AC-11-68 Status): `found`, `missing` or `refused: <reason>` (present but every such file refused)
    missing, unreadable = review_id_states(expected, folder_reviews(d))
    missing_ids = {m["review_id"] for m in missing}
    reasons: dict[str, list[str]] = {}
    for u in unreadable:
        reasons.setdefault(str(u["review_id"]), []).append(f"{u['review_file']}: {u['reason']}")
    for rid, name in sorted(expected.items()):
        state = ("missing" if rid in missing_ids else f"refused: {'; '.join(reasons[rid])}" if rid in reasons
                 else "found")
        bad = bad or state != "found"
        print(f"expected review id {rid} ({name or 'owner_review approvals without verdict rows'}): {state}")
    print(f"expected review ids: {len(expected)}, missing {len(missing_ids)}, refused {len(reasons)}")
    print(f"standing approval rows on a wrong (dish, draft hash): {standing}")
    if refused_counts is not None:  # #390 (AC-11-88 Status): counts only
        print(f"refused wrong rows recorded: {refused_counts['rows']}")
        print(f"refused wrong rows blocking a pending dish now: {refused_counts['blocking_pending']}")
        print(f"standing approval rows blocked by refused wrong rows: {refused_counts['blocked_approvals']}")
    return 1 if bad else 0


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m flavor_pipeline.composition_draft",
                                description=__doc__.split("\n")[0])
    p.add_argument("cmd", choices=["sheet", "status"])
    p.add_argument("--external-dir", type=Path, default=None, help="default: the pipeline config's external dir")
    p.add_argument("--database-url", default=None, help="default: DATABASE_URL")
    p.add_argument("--seed", type=int, default=DEFAULT_SEED, help="sample seed; use a new one for a fresh sheet")
    p.add_argument("--max-rows", type=_at_least_one, default=SHEET_MAX_ROWS,
                   help=f"sheet size (default {SHEET_MAX_ROWS}): the removal and flagged dishes fill the slots left "
                        "after the commons, changed drafts, fixed wrong rows and the sample (AC-11-77)")
    args = p.parse_args(argv)
    if args.external_dir is None:
        from flavor_pipeline.config import load_config
        args.external_dir = load_config().external_dir
    d = Path(args.external_dir) / DRAFT_DIR
    from flavor_pipeline.database import resolve_database_url

    if args.cmd == "status":
        # #420 (AC-11-104 When it happens (1)): the URL as the gate resolves it (cli `_gate_database_url`): the flag,
        # else DATABASE_URL, else the repo's `.env`; none configured -> without the database state
        try:
            url: str | None = resolve_database_url(args.database_url)
        except LookupError:
            url = None
        return _status(d, url)

    try:
        _, c = _write_sheet(args.database_url or resolve_database_url(), d, args.seed, args.max_rows)
    # AC-11-68, AC-11-83, AC-11-76 Missing model: neither the sheet nor drafts.csv
    except (ReviewFileMissing, ReviewFileRefused, DeliveredModelMissing) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    kind = "next sheet" if c["next_sheet"] else "sheet 1"
    print(f"{kind} written to {DRAFT_DIR}/{SHEET_FILE} under the external dir: {c['sheet_rows']} rows "
          f"({c['commons']} pending commons, {c['sampled']} sampled, {c['changed_draft']} changed drafts, "
          f"{c['wrong_fixed']} wrong rows fixed, {c['removed_rows']} removal, {c['flagged_rows']} flagged) of "
          f"{c['pending']} relabel_pending dishes; {c['flagged']} flagged by the label-composition check; "
          f"{c['owner_approved']} approved by the owner review")
    print(f"left for a later sheet: {c['removed_left']} removal dishes, {c['flagged_left']} flagged dishes "
          f"(--max-rows {c['max_rows']})")
    if c["free_slots"] == 0:
        print(f"the capped groups (removal and flagged dishes) got no slot: the commons, changed drafts, fixed wrong "
              f"rows and the sample fill {c['sheet_rows']} rows, --max-rows is {c['max_rows']}")
    print(f"never switch: {c['structure_unknown']} with no known structure, {c['without_country']} without "
          "a country; mark every row ok or wrong, then run `flavor-pipeline run` (or `stage`) and `load`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
