"""Country names -> ISO 3166-1 alpha-2 codes, and the display names we show.

Rules (docs/decisions.md, 2026-12-17):
- Every source's country text is mapped to a modern ISO alpha-2 code: by pycountry, or by the label map in
  data/seed/places/place_labels.csv for short and older names, historic states and sub-national places.
- Display names are the ISO short name, or the override in data/seed/places/place_overrides.csv.
- Broad regions (Middle East, Levant, Balkans, ...) are not countries: they become UN sub-region hints.
- Anything ambiguous (spans several modern countries, or is disputed) is left unmapped on purpose and is
  counted in the data-quality report instead of being guessed.
"""

import csv
from functools import cache

import pycountry

from flavor_pipeline.config import PIPELINE_DIR

# One override file for the whole app (AC-06-12): ISO short names everywhere, except where the file gives
# another display name. dbt loads the same file as the seed
# `place_overrides` (pipeline/dbt/dbt_project.yml), so dim_place and the staged country names read the
# same values.
# Columns: iso2, display_name (empty = keep the ISO short name), alt_names (";"-separated search terms),
# flag (empty = the flag for the code; "none" = no flag), note.
PLACE_OVERRIDES_CSV = PIPELINE_DIR.parent / "data" / "seed" / "places" / "place_overrides.csv"


def _load_display_overrides() -> dict[str, str]:
    with PLACE_OVERRIDES_CSV.open(newline="", encoding="utf-8") as f:
        return {r["iso2"]: r["display_name"] for r in csv.DictReader(f) if r["display_name"]}


DISPLAY_OVERRIDES: dict[str, str] = _load_display_overrides()

# Source labels that pycountry does not resolve, or resolves differently from how our sources mean them (short and
# older names, historic states, sub-national places): data in data/seed/places/place_labels.csv (label, iso2), so
# the code holds no mapping for any particular place. Labels are matched case-insensitively.
PLACE_LABELS_CSV = PIPELINE_DIR.parent / "data" / "seed" / "places" / "place_labels.csv"


def _load_synonyms() -> dict[str, str]:
    with PLACE_LABELS_CSV.open(newline="", encoding="utf-8") as f:
        return {_clean(r["label"]): r["iso2"] for r in csv.DictReader(f)}


# Broad regions (not countries) -> UN sub-regions, as used in WorldCuisines `region1`.
# Extends WD_REGION in analysis/wikidata_overlap/match_wd.py.
REGION_HINTS: dict[str, frozenset[str]] = {k: frozenset(v) for k, v in {
    "middle east": {"Western Asia", "Northern Africa"}, "near east": {"Western Asia"},
    "levant": {"Western Asia"}, "bilad al-sham": {"Western Asia"}, "north africa": {"Northern Africa"},
    "maghreb": {"Northern Africa"}, "west africa": {"Western Africa"}, "east africa": {"Eastern Africa"},
    "central asia": {"Central Asia"}, "soviet central asia": {"Central Asia"},
    "caucasus": {"Western Asia", "Central Asia"}, "south caucasus": {"Western Asia"},
    "eastern europe": {"Eastern Europe"}, "central europe": {"Western Europe", "Eastern Europe"},
    "southeastern europe": {"Southern Europe", "Eastern Europe"},
    "indian subcontinent": {"Southern Asia"}, "south asia": {"Southern Asia"},
    "southeast asia": {"South Eastern Asia"}, "asean": {"South Eastern Asia"},
    "balkans": {"Southern Europe", "Eastern Europe"},
    "ottoman empire": {"Western Asia", "Southern Europe", "Northern Africa"},
    "byzantine empire": {"Western Asia", "Southern Europe"}, "roman empire": {"Southern Europe"},
    "persian empire": {"Southern Asia", "Western Asia"}, "middle eastern empires": {"Western Asia"},
    "ancient near east": {"Western Asia"}, "mesopotamia": {"Western Asia"}, "west asia": {"Western Asia"},
    "arabian peninsula": {"Western Asia"}, "kurdistan": {"Western Asia"},
    "latin america": {"Central America", "South America", "Caribbean"}, "mesoamerica": {"Central America"},
    "caribbean": {"Caribbean"}, "south america": {"South America"}, "north america": {"Northern America"},
    "scandinavia": {"Northern Europe"}, "nordic countries": {"Northern Europe"},
    "low countries": {"Western Europe"}, "mediterranean basin": {"Southern Europe", "Northern Africa"},
    "polynesia": {"Polynesia"}, "europe": {"Europe"}, "asia": {"Asia"}, "africa": {"Africa"},
    "americas": {"Americas"},
}.items()}

# Pseudo-countries meaning "everywhere" (WorldCuisines uses "Global").
GLOBAL_NAMES = frozenset({"global", "internationality"})


def _clean(name: str) -> str:
    return name.replace("’", "'").replace("‘", "'").strip().casefold()


SYNONYMS: dict[str, str] = _load_synonyms()


@cache
def _iso_index() -> dict[str, str]:
    idx: dict[str, str] = {}
    for c in pycountry.countries:
        for attr in ("name", "common_name", "official_name"):
            v = getattr(c, attr, None)
            if v:
                idx[_clean(v)] = c.alpha_2
    return idx


def to_iso(name: str | None) -> str | None:
    """Country text -> ISO alpha-2, or None if it is not (clearly) one modern country."""
    if not name:
        return None
    k = _clean(name)
    if k in SYNONYMS:
        return SYNONYMS[k]
    return _iso_index().get(k)


def region_hints(name: str | None) -> frozenset[str]:
    """UN sub-regions for a broad region name ('Levant' -> {'Western Asia'}); empty if not a region."""
    if not name:
        return frozenset()
    return REGION_HINTS.get(_clean(name), frozenset())


def is_global(name: str | None) -> bool:
    return bool(name) and _clean(name) in GLOBAL_NAMES


def classify(name: str | None) -> tuple[str, str | None, frozenset[str]]:
    """Return (kind, iso2, region_hints) where kind is 'country', 'region', 'global', 'unmapped' or 'empty'."""
    if not name or not name.strip() or _clean(name) == "nan":
        return "empty", None, frozenset()
    iso = to_iso(name)
    if iso:
        return "country", iso, frozenset()
    if is_global(name):
        return "global", None, frozenset()
    hints = region_hints(name)
    if hints:
        return "region", None, hints
    return "unmapped", None, frozenset()


def display_name(iso2: str) -> str:
    """Name shown to users for an ISO alpha-2 code: the override if the file has one, else the ISO short name."""
    code = iso2.upper()
    if code in DISPLAY_OVERRIDES:
        return DISPLAY_OVERRIDES[code]
    c = pycountry.countries.get(alpha_2=code)
    if c is None:
        raise KeyError(f"unknown ISO alpha-2 code: {iso2!r}")
    return getattr(c, "common_name", None) or c.name
