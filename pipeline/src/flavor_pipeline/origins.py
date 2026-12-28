"""Dish origins: kind, inspired-by places, story and card blurb (#210, AC-11-35 to AC-11-38).

Two inputs, both per dish:

  data/seed/catalog/dish_origins.csv   reviewed seed rows (`source = curated`): the place where a dish was created
                                       (moves the dish's catalog place; the dish id never changes), its kind and
                                       inspired-by places. Lives next to the catalog CSV.
  <external>/llm_origins/              one-time LLM drafts (origin_draft.py) of kind, inspired-by places, story and
                                       blurb, loaded only after the owner's spot check passed.

Staging writes one row per dish and source (dish_origins.csv -> raw.dish_origins); dbt (int_dish_origins) merges
them, the seed winning. Every row is checked here against the dish's final place, and dbt tests the same rules on
the mart. Places are ISO alpha-2 codes, the keys of the places table; no place is special-cased.
"""

import csv
import re
from collections import Counter
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any

from flavor_pipeline import countries
from flavor_pipeline.quality import Step

KINDS = ("traditional", "fusion", "diaspora", "modern", "shared")
SEED_FILE = "dish_origins.csv"
SEED_SOURCE = "curated"
SEED_COLUMNS = ["dish_id", "place_code", "subregion", "origin_kind", "inspired_by", "source", "version", "note"]
STAGING_COLUMNS = ["dish_id", "source", "origin_kind", "inspired_by", "origin_story", "origin_blurb", "version",
                   "model", "prompt_version"]
COUNTRY_SOURCE = "dish_origins"
SHARED_SOURCE = "shared"  # country_source of a dish with no single place (AC-11-61)
MAX_STORY_SENTENCES = 3
MAX_STORY_CHARS = 450
MAX_BLURB_SENTENCES = 2
MAX_BLURB_CHARS = 160

# Same list as the app's reasons and descriptions (apps/web/src/engine/templates/wording.ts BANNED_TERMS).
BANNED = re.compile(r"\b(score|percent|algorithm|ai|model|vector|match rate|exotic|strange|weird|bizarre|"
                    r"surprisingly|acquired taste)\b|%", re.IGNORECASE)
# Origin claims and identity statements the owner does not want on a dish (a contested origin is `shared`).
CONTESTED = re.compile(r"\b(disputed?|contested|claims?|claimed|rightful(ly)?|stole|stolen|belongs? to|occupied|"
                       r"occupation|homeland|nationalis\w*|propaganda|true origin|real origin|genocide|colonial\w*)\b",
                       re.IGNORECASE)
NOT_NEUTRAL = re.compile(r"\b(you|you're|your|yours|we|we're|our|ours)\b", re.IGNORECASE)


def _sentences(text: str) -> list[str]:
    return [s for s in (p.strip() for p in re.split(r"[.!?]+(?=\s|$)", text)) if re.search(r"\w", s)]


def known_code(code: str) -> bool:
    try:
        countries.display_name(code)
    except KeyError:
        return False
    return True


def check_kind(kind: str | None, inspired_by: Sequence[str], place: str | None,
               known: Iterable[str] | None = None) -> str | None:
    """None when the kind and inspired-by places follow the rules; else the reason the row is dropped."""
    if kind not in KINDS:
        return "invalid_kind"
    known_set = set(known) if known is not None else None
    if any((c not in known_set) if known_set is not None else not known_code(c) for c in inspired_by):
        return "unknown_place_code"
    if len(set(inspired_by)) != len(inspired_by):
        return "duplicate_place"
    if kind == "traditional" and inspired_by:
        return "traditional_with_inspired_by"
    if kind == "shared":
        if len(inspired_by) < 2:
            return "shared_needs_two_places"
        if place is not None and place not in inspired_by:
            return "shared_without_own_place"
    elif place is not None and place in inspired_by:
        return "own_place_in_inspired_by"
    return None


def check_text(kind: str | None, story: str | None, blurb: str | None) -> str | None:
    """None when story and blurb are short, neutral and make no contested claim; else the reason."""
    if kind is None and (story or blurb):
        return "text_without_kind"
    if kind == "traditional" and blurb:
        return "traditional_with_blurb"
    for text in (t for t in (story, blurb) if t):
        if BANNED.search(text):
            return "banned_term"
        if CONTESTED.search(text):
            return "contested_or_political"
        if NOT_NEUTRAL.search(text):
            return "not_neutral"
    if story and (len(story) > MAX_STORY_CHARS or len(_sentences(story)) > MAX_STORY_SENTENCES):
        return "story_too_long"
    if blurb:
        if "\n" in blurb.strip():
            return "blurb_not_one_line"
        if len(blurb) > MAX_BLURB_CHARS or len(_sentences(blurb)) > MAX_BLURB_SENTENCES:
            return "blurb_too_long"
    return None


def split_codes(cell: str | None) -> list[str]:
    return [c.strip().upper() for c in (cell or "").split(";") if c.strip()]


def load_seed(path: Path) -> list[dict[str, str]]:
    """The seed rows as written; no file means no seed."""
    if not path.exists():
        return []
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def apply_seed(cat_rows: Sequence[dict[str, Any]], seed: Sequence[dict[str, str]]
               ) -> tuple[list[dict[str, Any]], Step]:
    """Catalog rows with each seeded dish moved to the place it was created (and its subregion, when given).

    The dish id and every other value stay; `country_source` says the place came from the origins seed. A `shared`
    row with a blank place for a dish that has no catalog code keeps the code null and sets `country_source = shared`
    (AC-11-61), so no later source (the research side file) fills it; a dish with a catalog code keeps it.
    """
    by_id = {r["dish_id"]: i for i, r in enumerate(cat_rows)}
    out = [dict(r) for r in cat_rows]
    dropped: Counter[str] = Counter()
    moved = 0
    for s in seed:
        i = by_id.get((s.get("dish_id") or "").strip())
        if i is None:
            dropped["unknown_dish_id"] += 1
            continue
        code = (s.get("place_code") or "").strip().upper()
        if code and not known_code(code):
            dropped["invalid_place_code"] += 1
            continue
        if code:
            if out[i]["country_code"] != code:
                moved += 1
            out[i].update(country_code=code, country_name=countries.display_name(code),
                          country_source=COUNTRY_SOURCE)
        elif (s.get("origin_kind") or "").strip() == "shared" and not (out[i]["country_code"] or "").strip():
            out[i].update(country_code=None, country_name=None, country_source=SHARED_SOURCE)
        if (s.get("subregion") or "").strip():
            out[i]["subregion"] = s["subregion"].strip()
    step = Step(SEED_SOURCE, "dish_origins_places", len(seed), len(seed) - sum(dropped.values()),
                dropped=dict(sorted(dropped.items())), notes={"moved": moved})
    return out, step


def _blank(v: Any) -> str | None:
    v = (v or "").strip() if isinstance(v, str) or v is None else v
    return v or None


def stage_origins(cat_rows: Sequence[dict[str, Any]], seed: Sequence[dict[str, str]],
                  drafts: Sequence[dict[str, Any]]) -> tuple[list[dict[str, Any]], Step]:
    """One staging row per dish and source, checked against the dish's final place (after apply_seed)."""
    place = {r["dish_id"]: r["country_code"] for r in cat_rows}
    candidates: list[dict[str, Any]] = []
    for s in seed:
        candidates.append({"dish_id": (s.get("dish_id") or "").strip(), "source": SEED_SOURCE,
                           "origin_kind": _blank(s.get("origin_kind")),
                           "inspired_by": split_codes(s.get("inspired_by")),
                           "origin_story": None, "origin_blurb": None, "version": _blank(s.get("version")),
                           "model": None, "prompt_version": None})
    for d in drafts:
        candidates.append({"dish_id": d["dish_id"], "source": d["source"], "origin_kind": d["origin_kind"],
                           "inspired_by": [c.upper() for c in d["inspired_by"]],
                           "origin_story": _blank(d.get("origin_story")), "origin_blurb": _blank(d.get("origin_blurb")),
                           "version": d["prompt_version"], "model": d["model"], "prompt_version": d["prompt_version"]})
    rows: list[dict[str, Any]] = []
    dropped: Counter[str] = Counter()
    for c in candidates:
        if c["dish_id"] not in place:
            dropped["unknown_dish_id"] += 1
            continue
        why = (check_kind(c["origin_kind"], c["inspired_by"], place[c["dish_id"]])
               or check_text(c["origin_kind"], c["origin_story"], c["origin_blurb"]))
        if why:
            dropped[why] += 1
            continue
        rows.append({k: c[k] for k in STAGING_COLUMNS})
    rows = list({(r["dish_id"], r["source"]): r for r in rows}.values())
    rows.sort(key=lambda r: (r["dish_id"], r["source"]))
    kinds = Counter(r["origin_kind"] for r in rows)
    step = Step("origins", "dish_origins", len(candidates), len(rows), dropped=dict(sorted(dropped.items())),
                notes={"by_source": dict(sorted(Counter(r["source"] for r in rows).items())),
                       "by_kind": dict(sorted(kinds.items()))})
    return rows, step


def inspired_by_codes(rows: Iterable[dict[str, Any]]) -> set[str]:
    return {c for r in rows for c in r["inspired_by"]}
