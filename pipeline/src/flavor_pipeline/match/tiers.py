"""Tiered name matching between our dishes and one external source.

Tiers, strongest first:
    exact             normalised primary names equal (case, spacing, diacritics, punctuation ignored)
    alias             any alternative name on our side (bracket-stripped, '/' parts, name + variant) equals the
                      external name or one of its aliases
    fuzzy_high        string score >= 90 AND the countries agree (same country, Greater China as one, or an
                      external row marked global); never for Vietnamese dishes (bun names one letter apart differ)
    fuzzy_review      string score >= 80, or >= 90 without country agreement
    related_contains  NOT the same dish: one name's words are a proper subset of the other's, with country
                      agreement (parent / variant link)
Only exact, alias and fuzzy_high count as matches (AC-11-06). Manual precision of the counted tiers:
docs/research/2026-12-17-wikidata-overlap.md section 3.

Fuzzy search: the score is max(ratio, token_sort_ratio, ratio without spaces). Candidates are the top 5 per
scorer (rapidfuzz, C speed) in both directions (our name -> external names and aliases, external name -> our
names), each then re-scored with the full score. The analysis scripts took the top 5 of the combined score, so the
pipeline can find a few more fuzzy candidates than they did; it never finds fewer above the cutoff for a pair that
is in some scorer's top 5.
"""

from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from rapidfuzz import fuzz, process

from flavor_pipeline.normalize import key, norm, strip_parens, variants_of
from flavor_pipeline.quality import Step

MATCHER_VERSION = "match-v1"
TIERS = ("exact", "alias", "fuzzy_high", "fuzzy_review", "related_contains")
TIER_RANK = {t: i + 1 for i, t in enumerate(TIERS)}
COUNTED_TIERS = frozenset({"exact", "alias", "fuzzy_high"})
FUZZ_HIGH, FUZZ_LOW = 90.0, 80.0
TOP_N = 5
# Wikidata and WorldCuisines treat these as separate countries; for "is it the same dish's home" they are one.
COUNTRY_GROUP = {"HK": "CN", "MO": "CN", "TW": "CN", "KP": "KR"}
NO_FUZZY_HIGH = frozenset({"VN"})
AGREE_RANK = {"same_country": 0, "global": 1, "unknown": 2, "different": 3}
# Generic words that may not on their own justify a "related_contains" link.
STOP = frozenset({
    "chicken", "pork", "beef", "fish", "rice", "soup", "curry", "salad", "bread", "cake", "noodles", "noodle",
    "stew", "fried", "egg", "eggs", "lamb", "mutton", "sauce", "pie", "with", "and", "de", "la", "al", "the",
    "del", "di", "da", "do", "a", "e", "en", "con", "sweet", "spicy", "hot", "cold", "style", "roast", "grilled",
    "meat", "vegetable", "vegetables", "potato", "potatoes", "tofu", "shrimp", "prawn", "duck", "goat", "beans",
    "bean", "milk", "cheese", "dumplings", "dumpling", "pancake", "pancakes", "tea", "kebab", "bun", "buns"})

CANDIDATE_COLUMNS = ["matcher_version", "source", "dish_id", "external_id", "external_name", "tier", "tier_rank",
                     "is_counted", "score", "via", "country_agree", "is_best_for_dish", "is_best_for_external"]


def is_counted(tier: str) -> bool:
    return tier in COUNTED_TIERS


@dataclass
class Ref:
    """One external dish (a Wikidata item or a WorldCuisines row)."""
    external_id: str
    name: str
    aliases: list[str] = field(default_factory=list)
    country_codes: set[str] = field(default_factory=set)
    is_global: bool = False
    popularity: int = 0  # Wikidata sitelinks; tie-break between items with the same label


def _canon(codes: Iterable[str]) -> set[str]:
    return {COUNTRY_GROUP.get(c, c) for c in codes if c}


def _agreement(cc: str | None, r: Ref) -> str:
    if not cc:
        return "unknown"
    if _canon([cc]) & _canon(r.country_codes):
        return "same_country"
    if r.is_global:
        return "global"
    return "different" if r.country_codes else "unknown"


def _alt_names(d: dict[str, Any]) -> set[str]:
    alt = variants_of(d["canonical_name"])
    if d.get("variant_label"):
        alt |= variants_of(f"{d['canonical_name']} {d['variant_label']}")
    return alt


def _tokens(s: str) -> set[str]:
    return set(norm(strip_parens(s)).split())


def _score(a: str, b: str) -> float:
    return max(fuzz.ratio(a, b), fuzz.token_sort_ratio(a, b), fuzz.ratio(a.replace(" ", ""), b.replace(" ", "")))


def _top(query: str, choices: list[str], choices_ns: list[str]) -> set[int]:
    """Indexes of choices in the top N of any of the three scorers (score >= FUZZ_LOW)."""
    hits: set[int] = set()
    for q, ch, scorer in ((query, choices, fuzz.ratio), (query, choices, fuzz.token_sort_ratio),
                          (query.replace(" ", ""), choices_ns, fuzz.ratio)):
        for _, _, i in process.extract(q, ch, scorer=scorer, limit=TOP_N, score_cutoff=FUZZ_LOW):
            hits.add(i)
    return hits


def match(dishes: list[dict[str, Any]], refs: list[Ref], *, source: str) -> list[dict[str, Any]]:
    """Candidate rows (CANDIDATE_COLUMNS), one per dish x external row, with that pair's strongest tier."""
    by_primary: dict[str, list[int]] = defaultdict(list)
    by_any: dict[str, list[int]] = defaultdict(list)
    name_keys: list[set[str]] = []
    alias_display: list[dict[str, str]] = []
    for ri, r in enumerate(refs):
        by_primary[key(r.name)].append(ri)
        nk = {key(v) for v in variants_of(r.name)}
        ad = {key(a): a for a in r.aliases if len(key(a)) >= 3}
        name_keys.append(nk)
        alias_display.append(ad)
        for k in nk | set(ad):
            by_any[k].append(ri)

    pairs: dict[tuple[int, int], tuple[int, float, str]] = {}  # (dish, ref) -> (tier rank, score, via)

    def add(di: int, ri: int, tier: str, score: float, via: str) -> None:
        new = (TIER_RANK[tier], score, via)
        cur = pairs.get((di, ri))
        if cur is None or (new[0], -new[1]) < (cur[0], -cur[1]):
            pairs[(di, ri)] = new

    # exact + alias
    for di, d in enumerate(dishes):
        primary = key(d["canonical_name"])
        for ri in by_primary.get(primary, []):
            add(di, ri, "exact", 100.0, "name=name")
        for k in {key(a) for a in _alt_names(d)}:
            for ri in by_any.get(k, []):
                via = "alt=name" if k in name_keys[ri] else f"alias:{alias_display[ri].get(k, k)}"
                add(di, ri, "alias", 100.0, via)

    # fuzzy, both directions
    def fuzzy_tier(di: int, ri: int, sc: float) -> str:
        cc = dishes[di].get("country_code")
        ok = _agreement(cc, refs[ri]) in ("same_country", "global")
        no_high = cc in NO_FUZZY_HIGH or bool(refs[ri].country_codes & NO_FUZZY_HIGH)
        return "fuzzy_high" if sc >= FUZZ_HIGH and ok and not no_high else "fuzzy_review"

    ref_strings: list[str] = []
    ref_owner: list[int] = []
    for ri, r in enumerate(refs):
        for s in {norm(r.name), norm(strip_parens(r.name))} | {norm(a) for a in r.aliases}:
            if len(s.replace(" ", "")) >= 4:
                ref_strings.append(s)
                ref_owner.append(ri)
    our_strings: list[str] = []
    our_owner: list[int] = []
    for di, d in enumerate(dishes):
        for s in {norm(d["canonical_name"]), norm(strip_parens(d["canonical_name"]))}:
            if len(s.replace(" ", "")) >= 4:
                our_strings.append(s)
                our_owner.append(di)
    ref_ns = [s.replace(" ", "") for s in ref_strings]
    our_ns = [s.replace(" ", "") for s in our_strings]

    best_score: dict[tuple[int, int], float] = {}
    for di, d in enumerate(dishes):
        q = norm(d["canonical_name"])
        if q:
            for ci in _top(q, ref_strings, ref_ns):
                p = (di, ref_owner[ci])
                best_score[p] = max(best_score.get(p, 0.0), _score(q, ref_strings[ci]))
    for ri, r in enumerate(refs):
        q = norm(r.name)
        if q:
            for ci in _top(q, our_strings, our_ns):
                p = (our_owner[ci], ri)
                best_score[p] = max(best_score.get(p, 0.0), _score(q, our_strings[ci]))
    for (di, ri), sc in best_score.items():
        if sc >= FUZZ_LOW:
            add(di, ri, fuzzy_tier(di, ri, sc), round(float(sc), 1), "fuzzy")

    # related_contains: word-subset links, only where dish and external row have no other candidate yet
    ref_tokens = [_tokens(r.name) for r in refs]
    token_index: dict[str, set[int]] = defaultdict(set)
    for ri, ts in enumerate(ref_tokens):
        for t in ts - STOP:
            if len(t) >= 3:
                token_index[t].add(ri)
    have_d = {di for di, _ in pairs}
    have_r = {ri for _, ri in pairs}
    for di, d in enumerate(dishes):
        ot = _tokens(d["canonical_name"])
        cands = set().union(*(token_index.get(t, set()) for t in ot - STOP))
        for ri in cands:
            if di in have_d and ri in have_r:
                continue
            wt = ref_tokens[ri]
            sub = wt if wt < ot else (ot if ot < wt else None)
            if not sub or not (sub - STOP):
                continue
            if _agreement(d.get("country_code"), refs[ri]) in ("same_country", "global"):
                add(di, ri, "related_contains", 0.0, "word-subset")

    # assemble, then flag the best candidate per dish and per external row
    rows: list[dict[str, Any]] = []
    for (di, ri), (rank, score, via) in pairs.items():
        d, r = dishes[di], refs[ri]
        tier = TIERS[rank - 1]
        rows.append({"matcher_version": MATCHER_VERSION, "source": source, "dish_id": d["dish_id"],
                     "external_id": r.external_id, "external_name": r.name, "tier": tier, "tier_rank": rank,
                     "is_counted": is_counted(tier), "score": score, "via": via,
                     "country_agree": _agreement(d.get("country_code"), r), "is_best_for_dish": False,
                     "is_best_for_external": False, "_pop": r.popularity})

    def strength(x: dict[str, Any]) -> tuple[int, int, float]:
        return x["tier_rank"], AGREE_RANK[x["country_agree"]], -x["score"]

    for group_key, flag, tie in (("dish_id", "is_best_for_dish", lambda x: (-x["_pop"], x["external_id"])),
                                 ("external_id", "is_best_for_external", lambda x: (x["dish_id"],))):
        best: dict[str, dict[str, Any]] = {}
        for x in rows:
            k = x[group_key]
            if k not in best or (*strength(x), *tie(x)) < (*strength(best[k]), *tie(best[k])):
                best[k] = x
        for x in best.values():
            x[flag] = True
    for x in rows:
        del x["_pop"]
    rows.sort(key=lambda x: (x["dish_id"], x["tier_rank"], x["external_id"]))
    return rows


def refs_from_wikidata(wd_rows: list[dict[str, Any]]) -> list[Ref]:
    return [Ref(external_id=r["qid"], name=r["label"], aliases=list(r.get("aliases") or []),
                country_codes=set(r.get("country_codes") or []), popularity=int(r.get("sitelinks") or 0))
            for r in wd_rows]


def refs_from_worldcuisines(wc_rows: list[dict[str, Any]]) -> list[Ref]:
    # Only names, aliases and countries are read: WorldCuisines description text is never used or stored.
    return [Ref(external_id=str(r["row_idx"]), name=r["name"], aliases=list(r.get("aliases") or []),
                country_codes=set(r.get("country_codes") or []), is_global=bool(r.get("is_global")))
            for r in wc_rows]


def build_candidates(catalog_rows: list[dict[str, Any]], wd_rows: list[dict[str, Any]],
                     wc_rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], Step]:
    """Match the staged catalog against both sources. Returns (candidate rows, data-quality step)."""
    rows = (match(catalog_rows, refs_from_wikidata(wd_rows), source="wikidata")
            + match(catalog_rows, refs_from_worldcuisines(wc_rows), source="worldcuisines"))
    best_tier: dict[str, Counter[str]] = {"wikidata": Counter(), "worldcuisines": Counter()}
    counted: dict[str, set[str]] = {"wikidata": set(), "worldcuisines": set()}
    per_tier: dict[str, Counter[str]] = {"wikidata": Counter(), "worldcuisines": Counter()}
    for r in rows:
        per_tier[r["source"]][r["tier"]] += 1
        if r["is_best_for_dish"]:
            best_tier[r["source"]][r["tier"]] += 1
        if r["is_counted"]:
            counted[r["source"]].add(r["dish_id"])
    order = {t: i for i, t in enumerate(TIERS)}

    def ordered(c: Counter[str]) -> dict[str, int]:
        return {t: c[t] for t in sorted(c, key=order.__getitem__)}

    step = Step("matching", "external_matches", len(catalog_rows), len(rows), notes={
        "matcher_version": MATCHER_VERSION,
        "counted_tiers": sorted(COUNTED_TIERS, key=order.__getitem__),
        "best_tier_per_dish": {s: ordered(c) for s, c in best_tier.items()},
        "counted_dishes": {"wikidata": len(counted["wikidata"]), "worldcuisines": len(counted["worldcuisines"]),
                           "either": len(counted["wikidata"] | counted["worldcuisines"])},
        "candidate_pairs_per_tier": {s: ordered(c) for s, c in per_tier.items()},
        "note": "rows_out = candidate pairs (all tiers); only exact, alias and fuzzy_high count as matches",
    })
    return rows, step
