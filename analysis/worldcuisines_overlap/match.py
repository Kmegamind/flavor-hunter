"""Match our LLM-draft dish catalog against WorldCuisines food-kb (text columns).

Run from the flavor-hunter/ folder:
    analysis/.venv/bin/python -I analysis/worldcuisines_overlap/match.py

Inputs (read-only):
    data/seed/catalog/dishes.csv                 our 2,237 dishes
    data/seed/catalog/catalog-meta.json          per-dish ISO country (`co`)
    data/external/worldcuisines/food_kb_text.json
Outputs (next to this script):
    matches.csv, unmatched_ours.csv, unmatched_wc.csv, candidate_pairs_all.csv, stats.json

Tiers (lower number = stronger):
    1 exact        normalised primary names equal (spaces/diacritics/punctuation ignored)
    2 alias        any alternative name on our side (paren-stripped, slash parts, name+variant)
                   equals the WC name or any WC alias
    3 fuzzy_high   string score >= 90 AND country (or Greater-China / UK group) agrees
    4 fuzzy_review score >= 80, or >= 90 without country agreement
    5 related_contains  NOT the same dish: one name's words are a subset of the other's
                   ("Paella valenciana" vs "Paella", "Fried kibbeh" vs "Kibbeh"), with country agreement.
                   Reported separately as a parent/variant link, never counted as an overlap match.
"""
import ast
import csv
import json
import pathlib
import re
import unicodedata
from collections import Counter, defaultdict

import pandas as pd
from rapidfuzz import fuzz, process

HERE = pathlib.Path(__file__).resolve().parent
FH = HERE.parent.parent                      # flavor-hunter/
BACKUP = FH.parent / "_backup_2026-12-17"   # near_duplicates_v2.csv is not published; still read from the backup
OURS_CSV = FH / "data" / "seed" / "catalog" / "dishes.csv"
PROTO_JSON = FH / "data" / "seed" / "catalog" / "catalog-meta.json"
WC_JSON = FH / "data" / "external" / "worldcuisines" / "food_kb_text.json"

FUZZ_HIGH, FUZZ_LOW = 90, 80
TIER_NAME = {1: "exact", 2: "alias", 3: "fuzzy_high", 4: "fuzzy_review", 5: "related_contains"}
# generic words that may not on their own justify a "contains" link
STOP = {"chicken", "pork", "beef", "fish", "rice", "soup", "curry", "salad", "bread", "cake", "noodles", "noodle",
        "stew", "fried", "egg", "eggs", "lamb", "mutton", "sauce", "pie", "with", "and", "de", "la", "al", "the",
        "del", "di", "da", "do", "a", "e", "en", "con", "sweet", "spicy", "hot", "cold", "style", "roast", "grilled",
        "meat", "vegetable", "vegetables", "potato", "potatoes", "tofu", "shrimp", "prawn", "duck", "goat", "beans",
        "bean", "milk", "cheese", "dumplings", "dumpling", "pancake", "pancakes", "tea", "kebab", "bun", "buns"}

# ---------------------------------------------------------------- normalisation
_SPECIAL = str.maketrans({"ß": "ss", "đ": "d", "Đ": "d", "ı": "i", "ø": "o", "Ø": "o",
                          "æ": "ae", "Æ": "ae", "ł": "l", "Ł": "l", "œ": "oe", "þ": "th",
                          "’": "'", "‘": "'"})


def norm(s: str) -> str:
    """lowercase, strip diacritics/punctuation, '&'->and, collapse spaces."""
    if not s:
        return ""
    s = s.translate(_SPECIAL)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("&", " and ").replace("'", "")
    s = re.sub(r"[^\w]+", " ", s).replace("_", " ")
    return re.sub(r"\s+", " ", s).strip()


def key(s: str) -> str:
    """spacing-insensitive key: 'hot pot' == 'hotpot', 'pho bo' == 'phobo'."""
    return norm(s).replace(" ", "")


def strip_parens(s: str) -> str:
    return re.sub(r"\([^)]*\)", " ", s).strip()


def variants_of(name: str) -> set:
    out = {name, strip_parens(name)}
    for part in re.split(r"\s*/\s*", strip_parens(name)):
        out.add(part)
    return {v for v in out if len(key(v)) >= 3}


# ---------------------------------------------------------------- countries
SYN = {"Türkiye": "Turkey", "South Korea": "Korea", "North Korea": "Korea", "Czechia": "Czech Republic",
       "Côte d’Ivoire": "Côte d'Ivoire", "North Macedonia": "Macedonia", "DR Congo": "Democratic Republic of the Congo",
       "England": "United Kingdom", "Scotland": "United Kingdom", "Wales": "United Kingdom",
       "Guernsey": "United Kingdom", "Timor Leste": "Timor-Leste", "Brunei Darussalam": "Brunei",
       "Hong Kong": "China", "Macau": "China", "Taiwan": "China"}   # Greater-China treated as one group


def canon_country(c: str) -> str:
    return SYN.get(c, c)


# ---------------------------------------------------------------- load
def load_ours():
    proto = json.loads(PROTO_JSON.read_text())
    iso2name = proto["countries"]
    co_by_id = {d["i"]: d.get("co") for d in proto["dishes"]}
    rows = list(csv.DictReader(open(OURS_CSV, newline="")))
    region_as_country = set(iso2name.values()) | {"Korea", "Turkey"}
    out = []
    for r in rows:
        co = co_by_id.get(r["dish_id"])
        country = iso2name.get(co) if co else None
        if not country and r["region"] in region_as_country:
            country = r["region"]
        alt = variants_of(r["canonical_name"])
        if r["variant_label"]:
            alt |= variants_of(f"{r['canonical_name']} {r['variant_label']}")
        out.append(dict(dish_id=r["dish_id"], concept_id=r["concept_id"], canonical_name=r["canonical_name"],
                        variant_label=r["variant_label"], region=r["region"], subregion=r["subregion"],
                        meal_role=r["meal_role"], country=country or "",
                        country_c=canon_country(country) if country else "",
                        primary=key(r["canonical_name"]), alt_keys={key(a) for a in alt}))
    return out


def parse_alias(s):
    try:
        lst = ast.literal_eval(s) if s else []
    except (ValueError, SyntaxError):
        return []
    names = []
    for d in lst if isinstance(lst, list) else []:
        if not isinstance(d, dict):
            continue
        for k, v in d.items():
            if k in ("no_alias", "name") or v == "no_alias":
                continue
            if isinstance(k, str) and k.strip():
                names.append(k.strip())
    return names


MAIN_LIKE = {"meat", "stew", "noodle", "soup", "rice", "fish", "seafood", "pasta", "curry", "egg", "beans",
             "dumpling", "tofu", "chicken", "stir fry", "porridge", "casserole", "pizza", "hot pot", "lamb",
             "mutton", "cutlet", "skewer", "sandwich", "meatball", "platter", "sausage", "omelette", "lentil",
             "stuffed food", "wrap", "dim sum"}
SWEET_LIKE = {"dessert", "cake", "sweets", "cookies", "biscuit", "pudding", "confectionery", "candy",
              "doughnut", "jelly", "sugar", "sweet paste", "sweetener"}


def wc_course(coarse):
    s = set(coarse or [])
    if s & SWEET_LIKE:
        return "sweet"
    if s & MAIN_LIKE:
        return "main_like"
    return "other"   # bread, pastry, snack, side dish, salad, condiment, ...


def load_wc():
    rows = json.loads(WC_JSON.read_text())
    out = []
    for r in rows:
        aliases = parse_alias(r["alias"])
        names = variants_of(r["name"])
        alias_keys = {key(a) for a in aliases if len(key(a)) >= 3}
        countries = [c for c in (r["countries"] or []) if c]
        out.append(dict(wc_row_idx=r["row_idx"], wc_name=r["name"], wc_aliases=aliases,
                        wc_countries=countries, wc_countries_c={canon_country(c) for c in countries},
                        wc_area=r["area"] or [], wc_region1=r["region1"], wc_coarse=r["coarse_categories"] or [],
                        wc_fine=r["fine_categories"] or [], wc_cuisines=r["cuisines"] or [],
                        wc_course=wc_course(r["coarse_categories"]),
                        primary=key(r["name"]), name_keys={key(n) for n in names}, alias_keys=alias_keys,
                        alias_display={key(a): a for a in aliases}))
    return out


def country_region_table(wc):
    """country -> most common UN sub-region (region1), learnt from single-country WC rows."""
    tab = defaultdict(Counter)
    for w in wc:
        if len(w["wc_countries_c"]) == 1 and w["wc_region1"] not in ("nan", "Global"):
            tab[next(iter(w["wc_countries_c"]))][w["wc_region1"]] += 1
    t = {c: cnt.most_common(1)[0][0] for c, cnt in tab.items()}
    # fill countries we have that WC has no single-country row for
    t.update({k: v for k, v in {"Martinique": "Caribbean", "Curaçao": "Caribbean", "Guam": "Micronesia",
                                 "Samoa": "Polynesia", "Tonga": "Polynesia", "Vanuatu": "Melanesia",
                                 "Gabon": "Middle Africa", "Bahrain": "Western Asia"}.items() if k not in t})
    return t


def agreement(o, w, c2r):
    if not o["country_c"]:
        return "unknown"
    if o["country_c"] in w["wc_countries_c"] or o["country"] in w["wc_area"]:
        return "same_country"
    if "Global" in w["wc_countries_c"] or w["wc_region1"] == "Global":
        return "global"
    our_r = c2r.get(o["country_c"])
    wc_rs = {c2r.get(c) for c in w["wc_countries_c"]} | {w["wc_region1"]}
    if our_r and our_r in wc_rs:
        return "same_region"
    return "different"


AGREE_RANK = {"same_country": 0, "global": 1, "same_region": 2, "unknown": 3, "different": 4}


# ---------------------------------------------------------------- matching
def main():
    ours, wc = load_ours(), load_wc()
    c2r = country_region_table(wc)
    for o in ours:
        o["un_region"] = c2r.get(o["country_c"], "")

    wc_by_primary, wc_by_any = defaultdict(list), defaultdict(list)
    for i, w in enumerate(wc):
        wc_by_primary[w["primary"]].append(i)
        for k in w["name_keys"] | w["alias_keys"]:
            wc_by_any[k].append(i)

    pairs = {}   # (our_idx, wc_idx) -> dict(tier, score, via)

    def add(oi, wi, tier, score, via):
        cur = pairs.get((oi, wi))
        if cur is None or (tier, -score) < (cur["tier"], -cur["score"]):
            pairs[(oi, wi)] = dict(tier=tier, score=score, via=via)

    # tier 1 + 2
    for oi, o in enumerate(ours):
        for wi in wc_by_primary.get(o["primary"], []):
            add(oi, wi, 1, 100.0, "name=name")
        for k in o["alt_keys"]:
            for wi in wc_by_any.get(k, []):
                w = wc[wi]
                via = "alt=name" if k in w["name_keys"] else f"alias:{w['alias_display'].get(k, k)}"
                if k == o["primary"] and k in w["name_keys"] and k == w["primary"]:
                    continue
                add(oi, wi, 2, 100.0, via)

    # fuzzy both directions over spaced normalised strings
    wc_choices, wc_owner = [], []
    for wi, w in enumerate(wc):
        for s in {norm(w["wc_name"]), norm(strip_parens(w["wc_name"]))} | {norm(a) for a in w["wc_aliases"]}:
            if len(s.replace(" ", "")) >= 4:
                wc_choices.append(s); wc_owner.append(wi)
    our_choices, our_owner = [], []
    for oi, o in enumerate(ours):
        for s in {norm(o["canonical_name"]), norm(strip_parens(o["canonical_name"]))}:
            if len(s.replace(" ", "")) >= 4:
                our_choices.append(s); our_owner.append(oi)

    def scorer(a, b, **kw):
        return max(fuzz.ratio(a, b), fuzz.token_sort_ratio(a, b), fuzz.ratio(a.replace(" ", ""), b.replace(" ", "")))

    def fuzzy_tier(oi, wi, sc):
        ag = agreement(ours[oi], wc[wi], c2r)
        if sc >= FUZZ_HIGH and ag in ("same_country", "global"):
            return 3
        return 4

    for oi, o in enumerate(ours):
        q = norm(o["canonical_name"])
        for _, sc, ci in process.extract(q, wc_choices, scorer=scorer, limit=5, score_cutoff=FUZZ_LOW):
            add(oi, wc_owner[ci], fuzzy_tier(oi, wc_owner[ci], sc), round(sc, 1), "fuzzy")
    for wi, w in enumerate(wc):
        q = norm(w["wc_name"])
        for _, sc, ci in process.extract(q, our_choices, scorer=scorer, limit=5, score_cutoff=FUZZ_LOW):
            add(our_owner[ci], wi, fuzzy_tier(our_owner[ci], wi, sc), round(sc, 1), "fuzzy")

    # tier 5: word-subset (parent / variant) links, only where no better pair exists for that dish
    tok = lambda t: [x for x in norm(strip_parens(t)).split() if x]
    wc_tok_index = defaultdict(set)
    wc_toks = []
    for wi, w in enumerate(wc):
        ts = set(tok(w["wc_name"]))
        wc_toks.append(ts)
        for t in ts - STOP:
            if len(t) >= 3:
                wc_tok_index[t].add(wi)
    have_o = {oi for (oi, _) in pairs}
    have_w = {wi for (_, wi) in pairs}
    for oi, o in enumerate(ours):
        ot = set(tok(o["canonical_name"]))
        cands = set().union(*[wc_tok_index.get(t, set()) for t in ot - STOP]) if ot - STOP else set()
        for wi in cands:
            if oi in have_o and wi in have_w:
                continue
            wt = wc_toks[wi]
            sub = wt if wt < ot else (ot if ot < wt else None)
            if not sub or not (sub - STOP):
                continue
            if agreement(o, wc[wi], c2r) in ("same_country", "global"):
                add(oi, wi, 5, 0.0, "word-subset")

    # assemble pair table
    recs = []
    for (oi, wi), p in pairs.items():
        o, w = ours[oi], wc[wi]
        recs.append(dict(
            tier=TIER_NAME[p["tier"]], tier_rank=p["tier"], score=p["score"], via=p["via"],
            country_agree=agreement(o, w, c2r),
            dish_id=o["dish_id"], concept_id=o["concept_id"], canonical_name=o["canonical_name"],
            variant_label=o["variant_label"], region=o["region"], subregion=o["subregion"],
            our_country=o["country"], meal_role=o["meal_role"],
            wc_row_idx=w["wc_row_idx"], wc_name=w["wc_name"], wc_aliases="; ".join(w["wc_aliases"][:6]),
            wc_countries="; ".join(w["wc_countries"]), wc_region1=w["wc_region1"],
            wc_coarse="; ".join(w["wc_coarse"]), wc_fine="; ".join(w["wc_fine"]), wc_course=w["wc_course"],
            _oi=oi, _wi=wi))
    df = pd.DataFrame(recs)
    df["agree_rank"] = df["country_agree"].map(AGREE_RANK)
    df = df.sort_values(["tier_rank", "agree_rank", "score"], ascending=[True, True, False])
    # best match per side: lowest tier, then country agreement (tie-breaker), then score
    best_o = df.drop_duplicates("_oi")
    best_w = df.drop_duplicates("_wi")
    df["is_best_for_ours"] = df.index.isin(best_o.index)
    df["is_best_for_wc"] = df.index.isin(best_w.index)

    keep_cols = [c for c in df.columns if not c.startswith("_") and c != "agree_rank"]
    matched = df[(df["is_best_for_ours"] | df["is_best_for_wc"]) & (df["tier_rank"] <= 4)].copy()
    matched[keep_cols].to_csv(HERE / "matches.csv", index=False)
    df[keep_cols].to_csv(HERE / "candidate_pairs_all.csv", index=False)
    rel = df[(df["tier_rank"] == 5) & (df["is_best_for_ours"] | df["is_best_for_wc"])]
    rel[keep_cols].to_csv(HERE / "related_contains.csv", index=False)

    m4 = df[df["tier_rank"] <= 4]
    matched_o = set(m4["_oi"]); matched_w = set(m4["_wi"])
    un_o = pd.DataFrame([{k: v for k, v in o.items() if k not in ("alt_keys", "primary", "country_c")}
                         for i, o in enumerate(ours) if i not in matched_o])
    rel_by_o = rel.drop_duplicates("_oi").set_index("_oi")["wc_name"]
    un_o["related_wc_name"] = [rel_by_o.get(i, "") for i, o in enumerate(ours) if i not in matched_o]
    un_o.to_csv(HERE / "unmatched_ours.csv", index=False)
    un_w = pd.DataFrame([dict(wc_row_idx=w["wc_row_idx"], wc_name=w["wc_name"],
                              wc_aliases="; ".join(w["wc_aliases"][:6]), wc_countries="; ".join(w["wc_countries"]),
                              wc_region1=w["wc_region1"], wc_coarse="; ".join(w["wc_coarse"]),
                              wc_fine="; ".join(w["wc_fine"]), wc_course=w["wc_course"])
                         for i, w in enumerate(wc) if i not in matched_w])
    rel_by_w = rel.drop_duplicates("_wi").set_index("_wi")["canonical_name"]
    un_w["related_our_name"] = [rel_by_w.get(i, "") for i, w in enumerate(wc) if i not in matched_w]
    un_w.to_csv(HERE / "unmatched_wc.csv", index=False)

    # ------------------------------------------------------------ stats
    st = {"n_ours": len(ours), "n_wc": len(wc), "n_candidate_pairs": len(df)}
    st["ours_best_tier"] = best_o["tier"].value_counts().to_dict()
    st["ours_unmatched"] = len(ours) - int((best_o["tier_rank"] <= 4).sum())
    st["wc_best_tier"] = best_w["tier"].value_counts().to_dict()
    st["wc_unmatched"] = len(wc) - int((best_w["tier_rank"] <= 4).sum())
    st["agree_by_tier_ours"] = best_o.groupby("tier")["country_agree"].value_counts().unstack(fill_value=0).to_dict("index")

    allo = pd.DataFrame(ours)
    allo["best_tier"] = allo.index.map(best_o.set_index("_oi")["tier"]).fillna("unmatched")
    st["ours_region_x_tier"] = pd.crosstab(allo["region"], allo["best_tier"]).to_dict("index")
    st["ours_mealrole_x_tier"] = pd.crosstab(allo["meal_role"], allo["best_tier"]).to_dict("index")
    allw = pd.DataFrame(wc)
    allw["best_tier"] = allw.index.map(best_w.set_index("_wi")["tier"]).fillna("unmatched")
    st["wc_region1_x_tier"] = pd.crosstab(allw["wc_region1"], allw["best_tier"]).to_dict("index")
    st["wc_course_x_tier"] = pd.crosstab(allw["wc_course"], allw["best_tier"]).to_dict("index")
    # unmatched WC by first country
    first_c = allw[allw["best_tier"] == "unmatched"]["wc_countries"].map(lambda l: l[0] if l else "")
    st["wc_unmatched_top_countries"] = first_c.value_counts().head(30).to_dict()
    st["wc_unmatched_main_like_top_countries"] = allw[(allw["best_tier"] == "unmatched") & (allw["wc_course"] == "main_like")]["wc_countries"].map(lambda l: l[0] if l else "").value_counts().head(20).to_dict()
    st["wc_unmatched_coarse"] = Counter(c for l in allw[allw["best_tier"] == "unmatched"]["wc_coarse"] for c in l).most_common(20)

    # many-to-one: several of our dishes whose best match is the same WC row (strong tiers only)
    strong = best_o[best_o["tier_rank"] <= 2]
    multi = strong.groupby("wc_name")["canonical_name"].apply(list)
    st["wc_rows_matched_by_multiple_ours_strong"] = {k: v for k, v in multi.items() if len(v) > 1}
    # WC rows that are internal near-duplicates (same normalised key)
    wkeys = Counter(w["primary"] for w in wc)
    st["wc_internal_dup_keys"] = [k for k, n in wkeys.items() if n > 1]
    okeys = Counter(o["primary"] for o in ours)
    st["ours_internal_dup_keys"] = [k for k, n in okeys.items() if n > 1]

    # our near_duplicates file vs WC: do both sides of a pair hit the same WC row?
    nd = list(csv.DictReader(open(BACKUP / "dishdn" / "near_duplicates_v2.csv", newline="")))
    name2best = {r.canonical_name: (r.wc_name, r.tier) for r in best_o.itertuples()}
    st["near_dup_pairs"] = [dict(a=r["dish_a"], b=r["dish_b"], action=r["recommended_action"],
                                 wc_a=name2best.get(r["dish_a"]), wc_b=name2best.get(r["dish_b"])) for r in nd]

    (HERE / "stats.json").write_text(json.dumps(st, ensure_ascii=False, indent=1, default=str))
    print(json.dumps({k: st[k] for k in ("n_ours", "n_wc", "n_candidate_pairs", "ours_best_tier", "ours_unmatched",
                                        "wc_best_tier", "wc_unmatched", "agree_by_tier_ours")}, indent=1))


if __name__ == "__main__":
    main()
