"""Country names -> ISO 3166-1 alpha-2 codes, and the display names we show.

Rules (docs/decisions.md, 2026-12-17):
- Every source's country text is mapped to a modern ISO alpha-2 code. Historic states, official long names
  and sub-national places that sit clearly inside one modern country map to that country
  (Qing dynasty -> CN, Russian Empire -> RU, Bavaria -> DE, Hawaii -> US).
- Hong Kong, Macao and Taipei keep their own codes (HK, MO, TW). Display names follow Olympic (IOC) usage:
  "Hong Kong, China", "Macao, China", "Chinese Taipei".
- Broad regions (Middle East, Levant, Balkans, ...) are not countries: they become UN sub-region hints.
- Anything ambiguous (spans several modern countries, or is disputed) is left unmapped on purpose and is
  counted in the data-quality report instead of being guessed.
"""

import csv
from functools import cache

import pycountry

from flavor_pipeline.config import PIPELINE_DIR

# One override file for the whole app (AC-06-12): ISO short names everywhere, Olympic usage for HK, MO and TW,
# plus short forms where the ISO name is a long "X, Republic of" style name. dbt loads the same file as the seed
# `place_overrides` (pipeline/dbt/dbt_project.yml), so dim_place and the staged country names read the
# same values.
# Columns: iso2, display_name (empty = keep the ISO short name), alt_names (";"-separated search terms), note.
PLACE_OVERRIDES_CSV = PIPELINE_DIR.parent / "data" / "seed" / "places" / "place_overrides.csv"


def _load_display_overrides() -> dict[str, str]:
    with PLACE_OVERRIDES_CSV.open(newline="", encoding="utf-8") as f:
        return {r["iso2"]: r["display_name"] for r in csv.DictReader(f) if r["display_name"]}


DISPLAY_OVERRIDES: dict[str, str] = _load_display_overrides()

# Names that pycountry does not resolve, or resolves differently from how our sources mean them.
# Keys are matched case-insensitively.
SYNONYMS: dict[str, str] = {
    # common short / older English names
    "korea": "KR", "south korea": "KR", "north korea": "KP", "turkey": "TR", "russia": "RU",
    "macedonia": "MK", "ivory coast": "CI", "the gambia": "GM", "the bahamas": "BS", "palestine": "PS",
    "macau": "MO", "swaziland": "SZ", "timor leste": "TL", "micronesia": "FM", "dr congo": "CD",
    "democratic republic of the congo": "CD", "republic of the congo": "CG", "czech republic": "CZ",
    "vatican city": "VA", "cape verde": "CV", "bonaire": "BQ", "tahiti": "PF", "brunei": "BN",
    "united states virgin islands": "VI", "bosnia": "BA",
    # UK nations
    "england": "GB", "scotland": "GB", "wales": "GB", "northern ireland": "GB", "kingdom of scotland": "GB",
    # official / historic names of modern states (Wikidata "country of origin")
    "people's republic of china": "CN", "qing dynasty": "CN", "ming dynasty": "CN",
    "republic of china": "CN",  # Wikidata's 1912-1949 state item; matches the old matcher's WD_SYN
    "republic of ireland": "IE", "kingdom of the netherlands": "NL", "kingdom of france": "FR",
    "kingdom of italy": "IT", "kingdom of hungary": "HU", "empire of japan": "JP", "ryukyu kingdom": "JP",
    "russian empire": "RU", "soviet union": "RU", "grand principality of moscow": "RU", "novgorod rus": "RU",
    "ukrainian soviet socialist republic": "UA", "german empire": "DE", "west germany": "DE",
    "east germany": "DE", "ancient egypt": "EG", "ancient greece": "GR", "ancient rome": "IT",
    "mughal empire": "IN", "british raj": "IN", "hyderabad state": "IN", "portuguese india": "IN",
    "qajar iran": "IR", "persis": "IR", "grand duchy of lithuania": "LT", "south vietnam": "VN",
    "occupied palestinian territory": "PS", "kingdom of navarre": "ES", "al-andalus": "ES",
    # pre-division Korea: mapped to KR, as the old matcher grouped all Korea labels together
    "korean empire": "KR", "joseon": "KR", "goryeo": "KR", "goguryeo": "KR", "buyeo": "KR",
    "fourth republic of south korea": "KR", "korea under japanese rule": "KR",
    # Hong Kong / Macao / Taipei keep their own codes
    "british hong kong": "HK", "portuguese macau": "MO", "taiwan island": "TW",
    "taiwan under japanese rule": "TW", "tainan": "TW", "taichung": "TW", "hsinchu city": "TW",
    "yilan county": "TW", "changhua county": "TW", "daxi district": "TW",
    # sub-national places clearly inside one modern country
    "xinjiang": "CN", "tibet": "CN", "manchuria": "CN", "henan": "CN", "yunnan": "CN", "guangzhou": "CN",
    "zhenjiang": "CN", "lanxi": "CN", "haizhu district": "CN", "tengchong city": "CN",
    "hang prefecture": "CN",
    "hawaii": "US", "new england": "US", "new york": "US", "new york city": "US", "louisiana": "US",
    "minnesota": "US", "new jersey": "US", "saint paul": "US",
    "quebec": "CA", "acadia": "CA",
    "yucatán": "MX", "morelos": "MX",
    "bohemia": "CZ", "moravia": "CZ", "margraviate of moravia": "CZ", "moravian wallachia": "CZ",
    "southern germany": "DE", "bavaria": "DE", "saxony": "DE", "thuringia": "DE", "swabia": "DE",
    "hesse": "DE", "aschaffenburg": "DE", "nordfriesland district": "DE",
    "székely land": "RO",
    "sicily": "IT", "sardinia": "IT", "naples": "IT", "kingdom of naples": "IT", "liguria": "IT",
    "piedmont": "IT", "campania": "IT", "lombardy": "IT", "turin": "IT", "reggio calabria": "IT",
    "caltanissetta": "IT", "gioia tauro": "IT", "florence": "IT",
    "duchy of lorraine": "FR", "brittany": "FR", "provence": "FR", "touraine": "FR", "béarn": "FR",
    "pyrénées-orientales": "FR", "sète": "FR", "labourd": "FR",
    "basque country": "ES", "andalusia": "ES", "catalonia": "ES", "valencian community": "ES",
    "mallorca": "ES", "canary islands": "ES", "navarre": "ES", "region of murcia": "ES",
    "murcia city": "ES", "toledo province": "ES", "medina sidonia": "ES", "bilbao": "ES", "eibar": "ES",
    "enkarterri": "ES", "indautxu": "ES", "liébana": "ES",
    "madeira": "PT",
    "madhya pradesh": "IN", "odisha": "IN", "bhadrak": "IN",
    "java": "ID", "sulawesi": "ID", "jakarta": "ID", "bangka belitung islands": "ID",
    "sabah": "MY", "kedah": "MY", "malacca": "MY",
    "northern thailand": "TH", "central thailand": "TH",
    "kyūshū region": "JP", "kyushu": "JP", "kansai": "JP", "hiroshima": "JP",
    "tatarstan": "RU", "udmurtia": "RU", "ural": "RU", "chechnya": "RU",
    "beypazarı district": "TR",
    "odesa oblast": "UA",
    "cochabamba": "BO", "buenos aires": "AR", "piura department": "PE", "cañar province": "EC",
    "azuay province": "EC",
    "canton of vaud": "CH", "canton of berne": "CH", "canton of fribourg": "CH",
    "canton of st. gallen": "CH",
    "wallonia": "BE", "tyrol": "AT", "styria": "AT", "lower austria": "AT", "silesia": "PL",
    "corfu": "GR", "thasos": "GR", "tirana": "AL", "vojvodina": "RS", "gaza strip": "PS", "nablus": "PS",
    "fez": "MA", "enugu state": "NG", "nsukka/igbo-eze south": "NG",
}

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
    """Name shown to users for an ISO alpha-2 code (Olympic usage for HK, MO, TW)."""
    code = iso2.upper()
    if code in DISPLAY_OVERRIDES:
        return DISPLAY_OVERRIDES[code]
    c = pycountry.countries.get(alpha_2=code)
    if c is None:
        raise KeyError(f"unknown ISO alpha-2 code: {iso2!r}")
    return getattr(c, "common_name", None) or c.name
