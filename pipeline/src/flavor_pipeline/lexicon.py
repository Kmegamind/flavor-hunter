"""Ingredient lexicon: which ingredient names break which dietary rule, plus skip synonyms and numbing terms.

The data lives in `data/seed/ingredient_lexicon.json` (schema next to it). The same file is read by the pipeline
(this module, and `raw.ingredient_lexicon` for dbt), the recipe checker (feature 08) and the eligibility tests
(feature 07); its `matching` field states the matching rules every consumer must implement identically.
"""

import json
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from functools import cache, lru_cache
from pathlib import Path

from flavor_pipeline import unicode_classes as uc
from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.normalize import norm

LEXICON_PATH = REPO_ROOT / "data" / "seed" / "ingredient_lexicon.json"
SCHEMA_PATH = REPO_ROOT / "data" / "seed" / "ingredient_lexicon.schema.json"

# Same order as the catalog's *_status columns.
RULES = ("veg", "vegan", "gluten", "dairy", "peanut", "treenut", "sesame", "fish", "pork", "halal",
         "shellfish", "egg", "soy")
RULE_LISTS = ("terms", "hidden_forms", "may_contain", "exceptions")
DEFINITE = ("terms", "hidden_forms")
# raw.ingredient_lexicon.kind values: one per rule list, then the two global lists
ROW_KINDS = ("term", "hidden_form", "may_contain", "exception", "skip_synonym", "numbing_term")
_KIND_OF = dict(zip(RULE_LISTS, ROW_KINDS[:4], strict=True))


class LexiconError(ValueError):
    pass


@dataclass(frozen=True)
class Row:
    """One row of raw.ingredient_lexicon."""
    version: str
    kind: str
    key: str  # rule key; canonical skip term; "numbing"
    term: str
    source: str


# ---------------------------------------------------------------- loading and validation

def validate(data: dict) -> list[str]:
    """Every problem found (empty list = valid). Covers what consumers rely on, so no JSON-schema library is
    needed at run time; the tests additionally check the file against the JSON schema."""
    errs: list[str] = []
    if not isinstance(data, dict):
        return ["lexicon must be a JSON object"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", str(data.get("version", ""))):
        errs.append("version missing or not MAJOR.MINOR.PATCH")
    if not data.get("source"):
        errs.append("source missing")

    def check_terms(items: object, where: str, required: bool = False) -> list[str]:
        if not isinstance(items, list) or not all(isinstance(t, str) for t in items):
            errs.append(f"{where}: must be a list of strings")
            return []
        if required and not items:
            errs.append(f"{where}: no terms")
        for t in items:
            if not t or t != norm(t):
                errs.append(f"{where}: {t!r} is not normalised (expected {norm(t)!r})")
        dup = sorted({t for t in items if items.count(t) > 1})
        if dup:
            errs.append(f"{where}: duplicate terms {dup}")
        return items

    rules = data.get("rules")
    if not isinstance(rules, dict):
        errs.append("rules missing")
    else:
        missing, extra = set(RULES) - set(rules), set(rules) - set(RULES)
        if missing:
            errs.append(f"rules missing: {sorted(missing)}")
        if extra:
            errs.append(f"unknown rules: {sorted(extra)}")
        for rule, entry in rules.items():
            if not isinstance(entry, dict):
                errs.append(f"{rule}: must be an object")
                continue
            listed: list[str] = []
            for key in RULE_LISTS:
                items = check_terms(entry.get(key), f"{rule}.{key}", required=key == "terms")
                if key != "exceptions":
                    listed += items
            both = sorted({t for t in listed if listed.count(t) > 1})
            if both:
                errs.append(f"{rule}: terms in two lists {both}")

    skips = data.get("skip_synonyms")
    if not isinstance(skips, dict):
        errs.append("skip_synonyms missing")
    else:
        members: list[str] = []
        for canon, syns in skips.items():
            members += [canon, *check_terms(syns, f"skip_synonyms.{canon}")]
        check_terms([canon for canon in skips], "skip_synonyms keys")
        dup = sorted({t for t in members if members.count(t) > 1})
        if dup:
            errs.append(f"skip_synonyms: terms in two skip groups {dup}")
    check_terms(data.get("numbing_terms"), "numbing_terms", required=True)
    return errs


def load_lexicon(path: Path = LEXICON_PATH) -> dict:
    """Read and validate the lexicon; raises LexiconError listing every problem."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise LexiconError(f"cannot read ingredient lexicon {path}: {e}") from e
    errs = validate(data)
    if errs:
        raise LexiconError(f"invalid ingredient lexicon {path}:\n  " + "\n  ".join(errs))
    return data


def rows(lex: dict) -> list[Row]:
    """Flatten the lexicon into raw.ingredient_lexicon rows (a skip group includes its canonical term)."""
    v, src = lex["version"], lex["source"]
    out = [Row(v, _KIND_OF[key], rule, t, src)
           for rule, entry in lex["rules"].items() for key in RULE_LISTS for t in entry[key]]
    out += [Row(v, "skip_synonym", canon, t, src)
            for canon, syns in lex["skip_synonyms"].items() for t in [canon, *syns]]
    out += [Row(v, "numbing_term", "numbing", t, src) for t in lex["numbing_terms"]]
    return out


# ---------------------------------------------------------------- list items (AC-11-103, AC-11-105)

# AC-11-103 (#410, #418) [safety]: list items. A text splits into list items at every separator character of the
# ORIGINAL text (unicode_classes.is_separator: not a letter, number or mark, except space, tab, hyphens, apostrophes
# and `&`) and at the whole separator words below. An exception of a draft expansion rule (AC-11-103), and a lexicon
# exception, evidence exception or free-from phrase (AC-11-105, #412), applies only where its occurrence lies within
# one list item. The SQL twin is the macro list_item_ids (pipeline/dbt/macros/composition.sql), the TypeScript twin
# listItems (apps/web/src/engine/lexicon/lexicon.ts); both read character classes generated from unicode_classes.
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


def within_item(span: tuple[int, int], items: Sequence[tuple[int, int]]) -> bool:
    """The span [start, end) lies wholly in one list item."""
    return any(a <= span[0] and span[1] <= b for a, b in items)


# ---------------------------------------------------------------- matching (rules: the file's `matching` field)

@cache
def _pattern(term: str) -> re.Pattern[str]:
    t = norm(term)
    y_plural = re.search(r"[^aeiou]y$", t)  # anchovy -> anchovies
    stem = re.escape(t[:-1]) + "(?:y|ies)" if y_plural else re.escape(t) + "(?:s|es)?"
    return re.compile(r"(?<!\w)" + stem + r"(?!\w)")


def _spans(text: str, terms: Iterable[str]) -> list[tuple[str, int, int]]:
    return [(t, m.start(), m.end()) for t in terms for m in _pattern(t).finditer(text)]


def _found(text: str | None, terms: Iterable[str], exceptions: Iterable[str]) -> list[str]:
    """Terms occurring in `text` (the ORIGINAL text; matched on `norm(text)`) outside every exception occurrence
    that lies within one list item (matching rule 3 with AC-11-105 [safety]: an exception occurrence that spans a
    list separator shields nothing). The term occurrence itself is matched as before (it may span a separator)."""
    exceptions = list(exceptions)
    if exceptions:
        t, items = list_items(text)
        shields = [(s, e) for _, s, e in _spans(t, exceptions) if within_item((s, e), items)]
    else:
        t, shields = norm(text), []
    return sorted({term for term, s, e in _spans(t, terms)
                   if not any(a <= s and e <= b for a, b in shields)})


def term_hits(text: str, terms: Iterable[str]) -> list[str]:
    """Distinct terms found in `text`, leaving out a term found only inside a longer term found there
    (`fish sauce` counts once, not also as `fish`)."""
    t = norm(text)
    spans = _spans(t, terms)
    keep = {term for term, s, e in spans
            if not any((a <= s and e <= b) and (b - a) > (e - s) for _, a, b in spans)}
    return sorted(keep)


def _rules_hit(ingredient: str, lex: dict, keys: tuple[str, ...]) -> set[str]:
    return {rule for rule, entry in lex["rules"].items()
            if _found(ingredient, (t for k in keys for t in entry[k]), entry["exceptions"])}


def match_rules(ingredient: str, lex: dict) -> set[str]:
    """Rules this ingredient definitely breaks (a term or hidden form matches)."""
    return _rules_hit(ingredient, lex, DEFINITE)


def may_contain_rules(ingredient: str, lex: dict) -> set[str]:
    """Rules this ingredient may break ('Check the label'), excluding those it definitely breaks."""
    return _rules_hit(ingredient, lex, ("may_contain",)) - match_rules(ingredient, lex)


def skip_group(skip_term: str, lex: dict) -> list[str]:
    """Every term a user's skip stands for: its synonym group, or just the term itself."""
    s = norm(skip_term)
    for canon, syns in lex["skip_synonyms"].items():
        if s in (canon, *syns):
            return [canon, *syns]
    return [s] if s else []


def matches_skip(ingredient: str, skip_term: str, lex: dict) -> bool:
    return bool(_found(ingredient, skip_group(skip_term, lex), ()))


def is_numbing(ingredient: str, lex: dict) -> bool:
    return bool(_found(ingredient, lex["numbing_terms"], ()))
