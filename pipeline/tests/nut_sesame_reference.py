"""#394 reference matcher for peanut, tree nut and sesame ingredient evidence (AC-11-90, AC-11-91) [safety].

Shared by test_nut_sesame_evidence.py, test_wheat_evidence.py and test_dietary_derived.py, so every reference agrees.
Built on the AC-11-105 spec reference of list_item_reference.py (#412: an exception and a free-from phrase apply only
within one list item) over the Python lexicon matching rules 1 and 2. The free-from phrases are the 18 rows AC-11-91
lists (written here from the spec, not read from the seed file, so the database checks test the SQL against the spec;
a separate test checks that the seed file holds exactly these rows).
"""

from __future__ import annotations

from functools import cache

import list_item_reference as lr

from flavor_pipeline import lexicon as lx

# AC-11-90: the three rules and their lexicon keys
NUT_SESAME_RULES = {"peanut_free": "peanut", "tree_nut_free": "treenut", "sesame_free": "sesame"}

# AC-11-91: (rule, phrase), all kind `free_from`; 8 peanut, 6 treenut, 4 sesame
FREE_FROM_ROWS: frozenset[tuple[str, str]] = frozenset(
    {("peanut", p) for p in ("peanut free", "groundnut free", "nut free", "no peanut", "without peanut", "no nut",
                             "without nut", "allergen free")}
    | {("treenut", p) for p in ("nut free", "no nut", "without nut", "no tree nut", "without tree nut",
                                "allergen free")}
    | {("sesame", p) for p in ("sesame free", "no sesame", "without sesame", "allergen free")}
)
FREE_FROM_COUNTS = {"peanut": 8, "treenut": 6, "sesame": 4}


@cache
def _lex() -> dict:
    return lx.load_lexicon()


def free_from_phrases(key: str) -> list[str]:
    return sorted(p for k, p in FREE_FROM_ROWS if k == key)


def free_from_stops(text: str, key: str) -> bool:
    """AC-11-91 with AC-11-105 (#412): the rule `key` has a definite match in the item text and every one of its
    definite match occurrences is stopped by a free-from phrase occurrence (lexicon matching rules 1 and 2: normalised
    text, whole words, plural `s` / `es` on the last word) whose words all lie in the same list item as that match.
    A phrase that spans a list separator stops nothing; a definite match in another list item still gives evidence.
    Before #412 any phrase occurrence anywhere in the text stopped every match."""
    return definite(text, key) and not lr.free_from_evidence(text, key, free_from_phrases(key), _lex())


def definite(text: str, key: str) -> bool:
    """A definite match (term or hidden form) of the lexicon rule `key` outside the rule's exceptions, an exception
    shielding only within one list item (AC-11-105, the spec reference in list_item_reference.py)."""
    return key in lr.match_rules(text, _lex())


def nut_sesame_evidence(text: str, rule: str) -> bool:
    """AC-11-90: the item gives ingredient evidence for `rule` (peanut_free, tree_nut_free or sesame_free): a definite
    lexicon match that no free-from phrase of the rule in the same list item stops (AC-11-91, AC-11-105)."""
    key = NUT_SESAME_RULES[rule]
    return lr.free_from_evidence(text, key, free_from_phrases(key), _lex())
