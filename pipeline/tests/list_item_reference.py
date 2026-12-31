"""#412 reference matcher for AC-11-105 [safety]: an exception or a free-from phrase shields only within one list item.

Written from the spec (docs/features/11-data-model.md AC-11-105), not from the implementation, and shared by
test_lexicon_list_items_412.py, test_wheat_evidence.py (gluten evidence), nut_sesame_reference.py (free-from phrases)
and test_dietary_derived.py, so every Python reference agrees.

- List items: the one Python split of AC-11-103 (`list_items`: separator characters of the ORIGINAL text, separator
  words, and the fail-closed cases (c) in which every word is its own list item), shared and not copied. Today it
  lives in `flavor_pipeline.composition_draft`; AC-11-105 allows moving it (e.g. into `lexicon` or `normalize`), so it
  is looked up in those modules in turn. It returns `norm(text)` and the [start, end) character ranges of its list
  items in that normalised text.
- Rule (lexicon matching rule 3, AC-11-80, AC-11-85): a term occurrence is ignored only when it lies inside an
  exception occurrence whose words all lie in one list item. An exception occurrence that spans a separator shields
  nothing. The term occurrence itself is matched as before (it may span a separator).
- Free-from phrases (AC-11-91): a phrase occurrence that lies in one list item stops only the rule's definite matches
  that lie wholly in that same list item; a spanning phrase stops nothing; a definite match in another list item, or
  one that spans a separator, still gives evidence.

Occurrences are found with `lexicon._spans` (matching rules 1 and 2 on normalised text: whole words, plural s / es,
consonant + y -> ies), which AC-11-105 leaves unchanged.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from functools import cache

from flavor_pipeline import lexicon as lx

Span = tuple[int, int]


def _shared_list_items():
    """The one Python list-item split of AC-11-103 (shared, not copied), wherever AC-11-105 put it."""
    from flavor_pipeline import composition_draft, normalize

    for mod in (lx, normalize, composition_draft):
        fn = getattr(mod, "list_items", None)
        if callable(fn):
            return fn
    raise AssertionError("no shared list_items split found in lexicon, normalize or composition_draft (AC-11-103)")


def items(text: str | None) -> tuple[str, tuple[Span, ...]]:
    """(norm(text), list item ranges in it), from the original text."""
    n, rs = _shared_list_items()(text)
    return n, tuple(rs)


def _within_one(span: Span, rs: Sequence[Span]) -> Span | None:
    """The list item that holds the whole span, or None when the span crosses a separator."""
    return next(((a, b) for a, b in rs if a <= span[0] and span[1] <= b), None)


def shields(text: str | None, exceptions: Iterable[str]) -> list[Span]:
    """Exception occurrences that lie within one list item: the only ones that shield (AC-11-105 Rule)."""
    n, rs = items(text)
    return [(s, e) for _, s, e in lx._spans(n, list(exceptions)) if _within_one((s, e), rs)]


def occurrences(text: str | None, terms: Iterable[str], exceptions: Iterable[str]) -> list[tuple[str, int, int]]:
    """(term, start, end) of every term occurrence in norm(text) that no within-item exception occurrence holds."""
    n, _ = items(text)
    sh = shields(text, exceptions)
    return [(t, s, e) for t, s, e in lx._spans(n, list(terms)) if not any(a <= s and e <= b for a, b in sh)]


def found(text: str | None, terms: Iterable[str], exceptions: Iterable[str]) -> list[str]:
    """Distinct terms found (sorted), as `lexicon._found` should find them after AC-11-105."""
    return sorted({t for t, _, _ in occurrences(text, terms, exceptions)})


@cache
def lexicon() -> dict:
    return lx.load_lexicon()


def rule_hits(text: str | None, lex: dict | None = None) -> dict[str, dict[str, list[str]]]:
    """{lexicon rule key: {"definite": terms and hidden forms found, "may_contain": may-contain terms found}} for every
    key with at least one hit (each list sorted)."""
    lex = lex or lexicon()
    out: dict[str, dict[str, list[str]]] = {}
    for key, entry in lex["rules"].items():
        d = found(text, [*entry["terms"], *entry["hidden_forms"]], entry["exceptions"])
        m = found(text, entry["may_contain"], entry["exceptions"])
        if d or m:
            out[key] = {"definite": d, "may_contain": m}
    return out


def match_rules(text: str | None, lex: dict | None = None) -> set[str]:
    """What `lexicon.match_rules` should return after AC-11-105."""
    return {k for k, v in rule_hits(text, lex).items() if v["definite"]}


def may_contain_rules(text: str | None, lex: dict | None = None) -> set[str]:
    """What `lexicon.may_contain_rules` should return after AC-11-105."""
    return {k for k, v in rule_hits(text, lex).items() if v["may_contain"] and not v["definite"]}


# ------------------------------------------------------------------------------- gluten evidence (AC-11-80, AC-11-85)


def soy_sauce_match(text: str, lists: dict[str, list[str]]) -> bool:
    """AC-11-85: a sauce term outside every evidence exception occurrence of one list item, and either the whole
    normalised text is that sauce term or a sauce context occurs anywhere in the same text (condition (ii) is
    unchanged)."""
    n, _ = items(text)
    hit = found(text, lists["sauce_term"], lists["exception"])
    return bool(hit) and (n in hit or bool(lx._spans(n, lists["sauce_context"])))


def gluten_evidence(text: str, lists: dict[str, list[str]]) -> bool:
    """AC-11-80: (a) a term outside every evidence exception occurrence of one list item, or (b) a soy-sauce match."""
    return bool(found(text, lists["term"], lists["exception"])) or soy_sauce_match(text, lists)


# ------------------------------------------------------------------------------- free-from phrases (AC-11-91)


def free_from_items(text: str | None, phrases: Iterable[str]) -> list[Span]:
    """The list items that hold a whole free-from phrase occurrence (a spanning occurrence stops nothing)."""
    n, rs = items(text)
    out = []
    for _, s, e in lx._spans(n, list(phrases)):
        it = _within_one((s, e), rs)
        if it is not None:
            out.append(it)
    return out


def stopped(span: Span, text: str | None, phrases: Iterable[str]) -> bool:
    """A definite match occurrence is stopped when it lies wholly in a list item holding a whole phrase occurrence."""
    return any(a <= span[0] and span[1] <= b for a, b in free_from_items(text, phrases))


def free_from_evidence(text: str, key: str, phrases: Iterable[str], lex: dict | None = None) -> bool:
    """AC-11-90 with AC-11-91 and AC-11-105: a definite match of the rule `key` that no free-from phrase of its own
    list item stops."""
    lex = lex or lexicon()
    entry = lex["rules"][key]
    phrases = list(phrases)
    return any(not stopped((s, e), text, phrases)
               for _, s, e in occurrences(text, [*entry["terms"], *entry["hidden_forms"]], entry["exceptions"]))
