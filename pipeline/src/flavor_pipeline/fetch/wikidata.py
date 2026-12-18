"""Wikidata dish items (text facts only) via the public SPARQL endpoint. CC0 data.

Port of analysis/wikidata_overlap/fetch_wd.py. Dish set = items that are an instance or subclass of anything
under 'dish' (Q746549). One JSON file per query; Wikidata entity URIs are shortened to QIDs.
"""

import json
import time
import urllib.parse
from pathlib import Path
from typing import Any

from flavor_pipeline.fetch import sync_source
from flavor_pipeline.fetch.http import Sleep, Transport, request_json, urllib_transport
from flavor_pipeline.io import atomic_write_text

SOURCE = "wikidata"
ENDPOINT = "https://query.wikidata.org/sparql"
LICENCE = "CC0 1.0"
ENTITY_PREFIX = "http://www.wikidata.org/entity/"
DISH = "?item (wdt:P31|wdt:P279)/wdt:P279* wd:Q746549 ."

QUERIES: dict[str, str] = {
    # label, sitelink count, English Wikipedia article
    "labels": f"""SELECT ?item ?label ?sitelinks ?enwiki WHERE {{ {DISH}
        ?item rdfs:label ?label . FILTER(LANG(?label)="en")
        OPTIONAL {{ ?item wikibase:sitelinks ?sitelinks }}
        OPTIONAL {{ ?enwiki schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }} }}""",
    "altlabels": f"""SELECT ?item ?alt WHERE {{ {DISH}
        ?item skos:altLabel ?alt . FILTER(LANG(?alt)="en") }}""",
    "country": f"""SELECT ?item ?country ?countryLabel WHERE {{ {DISH}
        ?item wdt:P495 ?country . ?country rdfs:label ?countryLabel . FILTER(LANG(?countryLabel)="en") }}""",
    "cuisine": f"""SELECT ?item ?cuisineLabel ?cuisineCountryLabel WHERE {{ {DISH}
        ?item wdt:P2012 ?cuisine . ?cuisine rdfs:label ?cuisineLabel . FILTER(LANG(?cuisineLabel)="en")
        OPTIONAL {{ ?cuisine wdt:P17 ?cc . ?cc rdfs:label ?cuisineCountryLabel .
                    FILTER(LANG(?cuisineCountryLabel)="en") }} }}""",
    "materials": f"""SELECT ?item ?matLabel WHERE {{ {DISH}
        ?item (wdt:P186|wdt:P527) ?mat . ?mat rdfs:label ?matLabel . FILTER(LANG(?matLabel)="en") }}""",
    "direct_classes": f"""SELECT ?item ?cls WHERE {{ {DISH} ?item (wdt:P31|wdt:P279) ?cls . }}""",
}
# Native-language labels and alt labels (#175, AC-11-07): the item's labels in an official language (P37 -> code
# P424) of its country of origin or its cuisine's country. Languages are compared by primary subtag, because an
# official-language code (e.g. zh-tw for Taiwan) and the label tags (zh, zh-hant, zh-hans ...) often differ;
# ?lang is the label's own tag. match/native.py keeps the labels whose script matches the tag.
_NATIVE = """SELECT DISTINCT ?item ?lang ?label WHERE {{ {dish}
        ?item (wdt:P495|wdt:P2012/wdt:P17) ?country . ?country wdt:P37 ?language . ?language wdt:P424 ?code .
        ?item {prop} ?label . BIND(LANG(?label) AS ?lang)
        FILTER(STRBEFORE(CONCAT(?lang, "-"), "-") = STRBEFORE(CONCAT(LCASE(?code), "-"), "-")) }}"""
QUERIES["native_labels"] = _NATIVE.format(dish=DISH, prop="rdfs:label")
QUERIES["native_altlabels"] = _NATIVE.format(dish=DISH, prop="skos:altLabel")

# Category membership (transitive), used to sort items into course groups. Not limited to dishes (that join
# times out); staging intersects them with the dish set.
CATEGORIES: dict[str, str] = {
    "dessert": "Q182940", "confectionery": "Q5159627", "cake": "Q13276", "cookie": "Q13266",
    "candy": "Q185583", "sweet_dish": "Q2382369", "ice_cream": "Q13233", "pudding": "Q9053",
    "bread": "Q7802", "pastry": "Q477248", "baked_good": "Q2251745",
    "drink": "Q40050", "sauce": "Q178359", "condiment": "Q2596997",
    "snack": "Q749316", "appetizer": "Q1628963", "side_dish": "Q3688975", "salad": "Q9266",
    "street_food": "Q1316209",
    "meat_dish": "Q1427844", "fish_dish": "Q18679149", "seafood_dish": "Q11559422",
    "chicken_dish": "Q27994917", "pork_dish": "Q28100020", "beef_dish": "Q28100368",
    "lamb_dish": "Q18697490", "rice_dish": "Q21976260", "noodle_dish": "Q98826752",
    "pasta_dish": "Q18679685", "pasta": "Q178", "soup": "Q41415", "stew": "Q2920963", "curry": "Q164606",
    "pizza": "Q177", "egg_dish": "Q28100194", "vegetable_dish": "Q84431525", "potato_dish": "Q10514020",
    "sandwich": "Q28803", "dumpling": "Q1854639", "main_course": "Q772630", "porridge": "Q186817",
    "kebab": "Q179010",
}
for _name, _q in CATEGORIES.items():
    QUERIES[f"cat_{_name}"] = (
        f"SELECT DISTINCT ?item WHERE {{ ?item (wdt:P31|wdt:P279)/wdt:P279* wd:{_q} . }}"
    )


# Large result sets are cut off by WDQS under load (#19: `materials` and `country` truncated in 13 of 14
# attempts). These queries run as SHARDS smaller queries, one per last digit of the item's QID, merged
# before writing. Each shard computes the same dish set; only the rows returned are split.
SHARDS = 10
SHARDED: tuple[str, ...] = ("country", "materials", "direct_classes", "native_labels", "native_altlabels")


def query_texts(name: str) -> list[str]:
    """The SPARQL text(s) sent for one query: one per shard for SHARDED queries, else the query itself."""
    q = QUERIES[name]
    if name not in SHARDED:
        return [q]
    assert q.count(DISH) == 1, name
    return [q.replace(DISH, f'{DISH} FILTER(STRENDS(STR(?item), "{d}"))') for d in range(SHARDS)]


def _qid_num(v: str) -> int:
    return int(v[1:]) if v[:1] == "Q" and v[1:].isdigit() else -1


def canonical(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    """Drop exact duplicate rows and sort, so the file bytes (and sha256) change only when content does.

    WDQS returns rows in no fixed order and repeats a solution when several property paths reach it.
    """
    keyed = {json.dumps(r, ensure_ascii=False, sort_keys=True): r for r in rows}
    return [keyed[k] for k in sorted(keyed, key=lambda k: (_qid_num(keyed[k].get("item", "")), k))]


def simplify(bindings: list[dict[str, Any]]) -> list[dict[str, str]]:
    """SPARQL JSON bindings -> flat {field: value} rows with entity URIs shortened to QIDs."""
    return [{k: v["value"].replace(ENTITY_PREFIX, "") for k, v in b.items()} for b in bindings]


def run_query(query: str, *, transport: Transport = urllib_transport, sleep: Sleep = time.sleep
              ) -> list[dict[str, str]]:
    data = urllib.parse.urlencode({"query": query}).encode()
    res = request_json(ENDPOINT, data=data, timeout=180, retries=4, backoff=10.0, transport=transport,
                       sleep=sleep, headers={"Accept": "application/sparql-results+json",
                                             "Content-Type": "application/x-www-form-urlencoded"})
    return simplify(res["results"]["bindings"])


def fetch(out_dir: Path, *, refresh: bool = False, offline: bool = False, only: list[str] | None = None,
          transport: Transport = urllib_transport, sleep: Sleep = time.sleep,
          pause: float = 2.0) -> dict[str, Any]:
    """Fetch every query whose file is missing (or all with refresh). `only` limits the query set."""
    names = [n for n in QUERIES if not only or n in only]

    def make(name: str):
        def run() -> None:
            rows: list[dict[str, str]] = []
            for text in query_texts(name):  # a shard that still fails fails the group; nothing is written
                rows += run_query(text, transport=transport, sleep=sleep)
                sleep(pause)  # one query at a time with a pause: well inside WDQS rate limits
            atomic_write_text(out_dir / f"{name}.json",
                              json.dumps(canonical(rows), ensure_ascii=False, sort_keys=True))
        return run

    return sync_source(out_dir, source=SOURCE, source_url=ENDPOINT, licence=LICENCE,
                       groups=[(n, [f"{n}.json"], make(n)) for n in names], refresh=refresh,
                       offline=offline, extra={
                           "dish_root": "Q746549", "queries": {n: QUERIES[n] for n in names},
                           "sharded": {"shards": SHARDS, "by": "last digit of the item QID",
                                       "queries": [n for n in names if n in SHARDED]},
                           "row_order": "exact duplicate rows dropped; sorted by item QID, then row"})
