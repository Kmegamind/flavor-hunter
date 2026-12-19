"""Match our dish catalog against Wikidata dish items, with a focus on MAIN dishes.

Run from flavor-hunter/:
    uv run --project analysis --with rapidfuzz==3.14.7 python -I analysis/wikidata_overlap/match_wd.py

Reuses the normalisation and tier rules of analysis/worldcuisines_overlap/match.py:
    1 exact, 2 alias (Wikidata English aliases), 3 fuzzy_high (>=90 + same country),
    4 fuzzy_review (not counted), 5 related_contains (word subset, not counted).
Outputs next to this script: wd_items_clean.csv, matches.csv, unmatched_ours.csv, unmatched_wd.csv,
candidate_pairs_all.csv, related_contains.csv, stats.json
"""
import importlib.util
import json
import pathlib
from collections import Counter, defaultdict

import pandas as pd
from rapidfuzz import fuzz, process

HERE = pathlib.Path(__file__).resolve().parent
FH = HERE.parent.parent
RAW = FH / "data" / "external" / "wikidata"
spec = importlib.util.spec_from_file_location("wcm", HERE.parent / "worldcuisines_overlap" / "match.py")
wcm = importlib.util.module_from_spec(spec); spec.loader.exec_module(wcm)
norm, key, strip_parens, variants_of, canon_country, STOP = (wcm.norm, wcm.key, wcm.strip_parens, wcm.variants_of,
                                                             wcm.canon_country, wcm.STOP)
TIER_NAME = wcm.TIER_NAME

# items whose direct class says "not a real dish for us"
NOISE_CLASSES = {
    "Q16323605": "food brand", "Q167270": "trademark", "Q431289": "brand", "Q2424752": "product",
    "Q127658477": "Papa Louie special recipe (video game)", "Q15731648": "fictional food",
    "Q10855061": "archaeological find", "Q951964": "food product", "Q25403900": "food ingredient",
    "Q1778821": "cuisine", "Q2625877": "type of pasta (shape)", "Q1361086": "chocolate bar",
    "Q11312555": "candy bar", "Q16980826": "Jolly Rancher flavour",
}
GROUPS = [  # first group that matches wins
    ("sweet", ["dessert", "confectionery", "cake", "cookie", "candy", "sweet_dish", "ice_cream", "pudding"]),
    ("drink_sauce", ["drink", "sauce", "condiment"]),
    ("main_like", ["main_course", "meat_dish", "fish_dish", "seafood_dish", "chicken_dish", "pork_dish", "beef_dish",
                   "lamb_dish", "rice_dish", "noodle_dish", "pasta_dish", "soup", "stew", "curry", "pizza", "kebab"]),
    ("maybe_main", ["egg_dish", "vegetable_dish", "potato_dish", "dumpling", "sandwich", "porridge", "pasta"]),
    ("bread_pastry", ["bread", "pastry", "baked_good"]),
    ("side_snack", ["snack", "appetizer", "side_dish", "salad", "street_food"]),
]


# Wikidata uses historic states / official names / sub-national regions for "country of origin"
WD_SYN = {"People's Republic of China": "China", "Qing dynasty": "China", "Ming dynasty": "China",
          "Xinjiang": "China", "Republic of Ireland": "Ireland",
          "Korean Empire": "Korea", "Joseon": "Korea", "Fourth Republic of South Korea": "Korea",
          "Russian Empire": "Russia", "Soviet Union": "Russia", "Ancient Egypt": "Egypt",
          "Hawaii": "United States", "New England": "United States", "Kingdom of Hungary": "Hungary",
          "Bohemia": "Czech Republic", "Southern Germany": "Germany", "Székely Land": "Romania",
          "Kingdom of Italy": "Italy", "Empire of Japan": "Japan", "Scotland": "United Kingdom",
          "England": "United Kingdom", "Wales": "United Kingdom", "Netherlands": "Netherlands"}
# broad regions Wikidata sometimes gives instead of a country -> UN sub-regions (as used in the WC table)
WD_REGION = {"Middle East": {"Western Asia", "Northern Africa"}, "Near East": {"Western Asia"},
             "Levant": {"Western Asia"}, "North Africa": {"Northern Africa"}, "Maghreb": {"Northern Africa"},
             "West Africa": {"Western Africa"}, "East Africa": {"Eastern Africa"}, "Central Asia": {"Central Asia"},
             "Caucasus": {"Western Asia", "Central Asia"}, "Eastern Europe": {"Eastern Europe"},
             "Indian subcontinent": {"Southern Asia"}, "South Asia": {"Southern Asia"},
             "Southeast Asia": {"South Eastern Asia"}, "Balkans": {"Southern Europe", "Eastern Europe"},
             "Ottoman Empire": {"Western Asia", "Southern Europe", "Northern Africa"},
             "Byzantine Empire": {"Western Asia", "Southern Europe"}, "Persian Empire": {"Southern Asia", "Western Asia"},
             "Latin America": {"Central America", "South America", "Caribbean"}, "Caribbean": {"Caribbean"},
             "Scandinavia": {"Northern Europe"}, "Nordic countries": {"Northern Europe"}}


def wd_country(c):
    return canon_country(WD_SYN.get(c, c))


def load_json(name):
    p = RAW / f"{name}.json"
    return json.loads(p.read_text()) if p.exists() else []


def load_wd():
    lab = defaultdict(dict)
    for r in load_json("labels"):
        d = lab[r["item"]]
        d.setdefault("label", r["label"])
        d["sitelinks"] = max(int(r.get("sitelinks", 0) or 0), d.get("sitelinks", 0))
        if r.get("enwiki"):
            d["enwiki"] = r["enwiki"]
    multi = lambda name, field: _group(load_json(name), field)
    alts, countries = multi("altlabels", "alt"), multi("country", "countryLabel")
    cuis, cuis_c = multi("cuisine", "cuisineLabel"), multi("cuisine", "cuisineCountryLabel")
    mats, classes = multi("materials", "matLabel"), multi("direct_classes", "cls")
    cats = defaultdict(set)
    missing_cats = []
    for g, names in GROUPS:
        for n in names:
            rows = load_json(f"cat_{n}")
            if not rows:
                missing_cats.append(n)
            for r in rows:
                cats[r["item"]].add(n)
    items = []
    for q, d in lab.items():
        noise = sorted(NOISE_CLASSES[c] for c in classes.get(q, []) if c in NOISE_CLASSES)
        group = "unclassified"
        for g, names in GROUPS:
            if cats.get(q, set()) & set(names):
                group = g
                break
        ctry = sorted(set(countries.get(q, [])) | set(cuis_c.get(q, [])))
        items.append(dict(qid=q, label=d["label"], sitelinks=d.get("sitelinks", 0), enwiki=d.get("enwiki", ""),
                          aliases=sorted(set(alts.get(q, [])))[:15], countries=ctry,
                          cuisines=sorted(set(cuis.get(q, []))), materials=sorted(set(mats.get(q, [])))[:15],
                          categories=sorted(cats.get(q, set())), course_group=group,
                          noise="; ".join(noise), is_noise=bool(noise)))
    return items, missing_cats


def _group(rows, field):
    out = defaultdict(list)
    for r in rows:
        if r.get(field):
            out[r["item"]].append(r[field])
    return out


def main():
    ours = wcm.load_ours()
    c2r = wcm.country_region_table(wcm.load_wc())
    items, missing_cats = load_wd()
    allwd = pd.DataFrame(items)
    allwd.assign(aliases=allwd.aliases.map("; ".join), countries=allwd.countries.map("; ".join),
                 cuisines=allwd.cuisines.map("; ".join), materials=allwd.materials.map("; ".join),
                 categories=allwd.categories.map("; ".join)).to_csv(HERE / "wd_items_all.csv", index=False)
    wd = [w for w in items if not w["is_noise"]]
    for w in wd:
        w["countries_c"] = {wd_country(c) for c in w["countries"]}
        w["primary"] = key(w["label"])
        w["name_keys"] = {key(n) for n in variants_of(w["label"])}
        w["alias_keys"] = {key(a) for a in w["aliases"] if len(key(a)) >= 3}
        w["alias_display"] = {key(a): a for a in w["aliases"]}

    def agreement(o, w):
        if not o["country_c"]:
            return "unknown"
        if not w["countries_c"]:
            return "wd_no_country"
        if o["country_c"] in w["countries_c"]:
            return "same_country"
        our_r = c2r.get(o["country_c"])
        wd_rs = {c2r.get(c) for c in w["countries_c"]}
        for c in w["countries"]:
            wd_rs |= WD_REGION.get(c, set())
        if our_r and our_r in wd_rs:
            return "same_region"
        return "different"
    rank = {"same_country": 0, "wd_no_country": 1, "same_region": 2, "unknown": 3, "different": 4}

    by_primary, by_any = defaultdict(list), defaultdict(list)
    for i, w in enumerate(wd):
        by_primary[w["primary"]].append(i)
        for k in w["name_keys"] | w["alias_keys"]:
            by_any[k].append(i)
    pairs = {}

    def add(oi, wi, tier, score, via):
        cur = pairs.get((oi, wi))
        if cur is None or (tier, -score) < (cur["tier"], -cur["score"]):
            pairs[(oi, wi)] = dict(tier=tier, score=score, via=via)

    for oi, o in enumerate(ours):
        for wi in by_primary.get(o["primary"], []):
            add(oi, wi, 1, 100.0, "name=name")
        for k in o["alt_keys"]:
            for wi in by_any.get(k, []):
                w = wd[wi]
                if k == o["primary"] and k == w["primary"]:
                    continue
                via = "alt=name" if k in w["name_keys"] else f"alias:{w['alias_display'].get(k, k)}"
                add(oi, wi, 2, 100.0, via)

    def scorer(a, b, **kw):
        return max(fuzz.ratio(a, b), fuzz.token_sort_ratio(a, b), fuzz.ratio(a.replace(" ", ""), b.replace(" ", "")))

    def ftier(oi, wi, sc):
        return 3 if sc >= wcm.FUZZ_HIGH and agreement(ours[oi], wd[wi]) == "same_country" else 4

    wd_choices, wd_owner = [], []
    for wi, w in enumerate(wd):
        for s in {norm(w["label"]), norm(strip_parens(w["label"]))} | {norm(a) for a in w["aliases"]}:
            if len(s.replace(" ", "")) >= 4:
                wd_choices.append(s); wd_owner.append(wi)
    for oi, o in enumerate(ours):
        for _, sc, ci in process.extract(norm(o["canonical_name"]), wd_choices, scorer=scorer, limit=5,
                                         score_cutoff=wcm.FUZZ_LOW):
            add(oi, wd_owner[ci], ftier(oi, wd_owner[ci], sc), round(sc, 1), "fuzzy")

    # tier 5 word-subset links
    tok = lambda t: [x for x in norm(strip_parens(t)).split() if x]
    idx, wtoks = defaultdict(set), []
    for wi, w in enumerate(wd):
        ts = set(tok(w["label"])); wtoks.append(ts)
        for t in ts - STOP:
            if len(t) >= 3:
                idx[t].add(wi)
    have_o = {oi for oi, _ in pairs}
    for oi, o in enumerate(ours):
        if oi in have_o:
            continue
        ot = set(tok(o["canonical_name"]))
        cands = set().union(*[idx.get(t, set()) for t in ot - STOP]) if ot - STOP else set()
        for wi in cands:
            wt = wtoks[wi]
            sub = wt if wt < ot else (ot if ot < wt else None)
            if sub and (sub - STOP) and agreement(o, wd[wi]) in ("same_country", "wd_no_country"):
                add(oi, wi, 5, 0.0, "word-subset")

    recs = []
    for (oi, wi), p in pairs.items():
        o, w = ours[oi], wd[wi]
        recs.append(dict(tier=TIER_NAME[p["tier"]], tier_rank=p["tier"], score=p["score"], via=p["via"],
                         country_agree=agreement(o, w), dish_id=o["dish_id"], concept_id=o["concept_id"],
                         canonical_name=o["canonical_name"], variant_label=o["variant_label"], region=o["region"],
                         subregion=o["subregion"], our_country=o["country"], meal_role=o["meal_role"],
                         qid=w["qid"], wd_label=w["label"], wd_aliases="; ".join(w["aliases"][:6]),
                         wd_countries="; ".join(w["countries"]), wd_course_group=w["course_group"],
                         wd_categories="; ".join(w["categories"]), wd_sitelinks=w["sitelinks"],
                         wd_materials="; ".join(w["materials"][:8]), _oi=oi, _wi=wi))
    df = pd.DataFrame(recs)
    df["agree_rank"] = df["country_agree"].map(rank)
    # tie-break: tier, country agreement, then the better-known item (more sitelinks), then score
    df = df.sort_values(["tier_rank", "agree_rank", "wd_sitelinks", "score"], ascending=[True, True, False, False])
    best_o, best_w = df.drop_duplicates("_oi"), df.drop_duplicates("_wi")
    df["is_best_for_ours"] = df.index.isin(best_o.index)
    df["is_best_for_wd"] = df.index.isin(best_w.index)
    cols = [c for c in df.columns if not c.startswith("_") and c != "agree_rank"]
    df[cols].to_csv(HERE / "candidate_pairs_all.csv", index=False)
    df[(df.is_best_for_ours | df.is_best_for_wd) & (df.tier_rank <= 4)][cols].to_csv(HERE / "matches.csv", index=False)
    rel = df[(df.tier_rank == 5) & df.is_best_for_ours]
    rel[cols].to_csv(HERE / "related_contains.csv", index=False)

    strong = df[df.tier_rank <= 3]
    m4 = df[df.tier_rank <= 4]
    matched_o, matched_w = set(m4._oi), set(m4._wi)
    strong_w = set(strong._wi)
    rel_by_o = rel.drop_duplicates("_oi").set_index("_oi")["wd_label"]
    pd.DataFrame([dict(dish_id=o["dish_id"], canonical_name=o["canonical_name"], variant_label=o["variant_label"],
                       region=o["region"], subregion=o["subregion"], country=o["country"], meal_role=o["meal_role"],
                       related_wd_label=rel_by_o.get(i, ""))
                  for i, o in enumerate(ours) if i not in matched_o]).to_csv(HERE / "unmatched_ours.csv", index=False)
    unw = pd.DataFrame([dict(qid=w["qid"], label=w["label"], aliases="; ".join(w["aliases"][:6]),
                             countries="; ".join(w["countries"]), cuisines="; ".join(w["cuisines"]),
                             course_group=w["course_group"], categories="; ".join(w["categories"]),
                             sitelinks=w["sitelinks"], enwiki=w["enwiki"], materials="; ".join(w["materials"][:8]))
                        for i, w in enumerate(wd) if i not in matched_w])
    unw.sort_values("sitelinks", ascending=False).to_csv(HERE / "unmatched_wd.csv", index=False)

    # ---------------------------------------------------------------- stats
    W = pd.DataFrame(wd)
    W["matched"] = W.index.isin(list(strong_w))
    W["has_country"] = W.countries.map(bool)
    W["well_known"] = (W.sitelinks >= 3) | (W.enwiki != "")
    st = dict(n_ours=len(ours), n_wd_raw=len(items), n_wd_noise=int(allwd.is_noise.sum()), n_wd_clean=len(wd),
              missing_category_queries=missing_cats)
    st["wd_noise_reasons"] = Counter(r for n in allwd.noise if n for r in n.split("; ")).most_common()
    st["wd_course_group"] = W.course_group.value_counts().to_dict()
    st["wd_course_x_country"] = pd.crosstab(W.course_group, W.has_country).to_dict("index")
    st["wd_course_x_wellknown"] = pd.crosstab(W.course_group, W.well_known).to_dict("index")
    st["wd_course_x_matched"] = pd.crosstab(W.course_group, W.matched).to_dict("index")
    mains = W[W.course_group.isin(["main_like", "maybe_main"])]
    st["wd_mains_total"] = len(mains)
    st["wd_mains_with_country"] = int(mains.has_country.sum())
    st["wd_mains_with_country_wellknown"] = int((mains.has_country & mains.well_known).sum())
    st["wd_mains_unmatched_with_country_wellknown"] = int((mains.has_country & mains.well_known & ~mains.matched).sum())
    first_c = lambda l: wd_country(l[0]) if l else ""
    um = mains[mains.has_country & mains.well_known & ~mains.matched]
    st["wd_new_mains_top_countries"] = um.countries.map(first_c).value_counts().head(40).to_dict()
    st["wd_main_like_new"] = int((um.course_group == "main_like").sum())
    st["ours_best_tier"] = best_o.tier.value_counts().to_dict()
    st["ours_matched_strong"] = int((best_o.tier_rank <= 3).sum())
    st["agree_by_tier_ours"] = best_o.groupby("tier").country_agree.value_counts().unstack(fill_value=0).to_dict("index")
    O = pd.DataFrame(ours)
    O["best_tier"] = O.index.map(best_o.set_index("_oi").tier).fillna("unmatched")
    st["ours_mealrole_x_tier"] = pd.crosstab(O.meal_role, O.best_tier).to_dict("index")
    st["ours_region_x_tier"] = pd.crosstab(O.region, O.best_tier).to_dict("index")
    sb = best_o[best_o.tier_rank <= 3]
    st["mealrole_vs_wdgroup"] = pd.crosstab(sb.meal_role, sb.wd_course_group).to_dict("index")
    st["strong_country_agree"] = sb.country_agree.value_counts().to_dict()
    multi = sb.groupby("wd_label").canonical_name.apply(list)
    st["wd_items_matched_by_multiple_ours"] = {k: v for k, v in multi.items() if len(v) > 1}
    st["wd_dup_label_keys"] = int(sum(1 for n in Counter(w["primary"] for w in wd).values() if n > 1))
    # union with WorldCuisines
    wcm_path = HERE.parent / "worldcuisines_overlap" / "matches.csv"
    if wcm_path.exists():
        wc = pd.read_csv(wcm_path)
        wc_ids = set(wc[wc.is_best_for_ours & wc.tier.isin(["exact", "alias", "fuzzy_high"])].dish_id)
        wd_ids = set(sb.dish_id)
        mains_ids = set(O[O.meal_role == "main"].dish_id)
        st["union"] = dict(wc=len(wc_ids), wd=len(wd_ids), both=len(wc_ids & wd_ids), either=len(wc_ids | wd_ids),
                           mains_wc=len(wc_ids & mains_ids), mains_wd=len(wd_ids & mains_ids),
                           mains_either=len((wc_ids | wd_ids) & mains_ids), mains_total=len(mains_ids))
    (HERE / "stats.json").write_text(json.dumps(st, ensure_ascii=False, indent=1, default=str))
    print(json.dumps({k: st[k] for k in ["n_wd_raw", "n_wd_noise", "n_wd_clean", "missing_category_queries",
                                         "wd_course_group", "wd_mains_total", "wd_mains_with_country",
                                         "wd_mains_with_country_wellknown", "wd_mains_unmatched_with_country_wellknown",
                                         "ours_best_tier", "ours_matched_strong", "strong_country_agree",
                                         "union"] if k in st}, indent=1, default=str))


if __name__ == "__main__":
    main()
