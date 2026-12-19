# Wikidata dishes vs our dish catalog — overlap check, mains first

Date: 2026-12-17 · Our catalog: `dishdn/dishes_v2_llm_draft_master.csv` (2,237 dishes, 1,680 mains) · External: Wikidata items under *dish* (Q746549) · Companion report: `2026-12-17-worldcuisines-overlap.md` (same method)

## 1. What was done

1. **Fetched** (text facts only, no Wikipedia text, no images) every Wikidata item under *dish* (Q746549): English label and aliases, country of origin, cuisine, "made from" / "has part" ingredients, number of Wikipedia language editions (sitelinks), and membership in 42 categories (soup, stew, curry, meat dish, dessert, bread, drink, …). Details: `flavor-hunter/data/external/wikidata/SOURCE.md`.
2. **Cleaned:** 15,860 items have an English label. **1,629 are not real dishes** and were dropped by their class: 529 recipes from the *Papa Louie* video game, 446 food brands, 282 trademarks, 121 chocolate bars, 108 products, 107 pasta shapes, 81 brands, 81 candy bars, 74 Jolly Rancher flavours, 71 fictional foods, 55 archaeological finds, and a few others. **14,231 items remain.**
3. **Sorted each item into a course group** using the category tree (first rule that fits wins): *sweet* → *drink/sauce* → *main-like* (meat, fish, seafood, chicken/pork/beef/lamb dish, rice dish, noodle/pasta dish, soup, stew, curry, pizza, kebab, "main course") → *maybe-main* (egg, vegetable, potato dish, dumpling, sandwich, porridge, pasta) → *bread/pastry* → *side/snack* → *unclassified*.
4. **Matched** with exactly the same rules as the WorldCuisines check (exact name → alias → fuzzy ≥ 90 with same country → fuzzy-review → word-subset "related" link). Wikidata's historic or regional "countries" (Qing dynasty, Korean Empire, People's Republic of China, Middle East, Levant…) are mapped to modern countries or regions before the country check.
5. **Checked by hand:** 50 random pairs per counted tier (150 pairs), plus **60 random "new main" candidates** to see whether they are real, usable mains.

## 2. How big is Wikidata, and how many mains?

| Course group | Items | With a country | Well known (English Wikipedia or ≥ 3 language editions) |
|---|---:|---:|---:|
| **main-like** | **4,494** | 2,476 | 2,648 |
| **maybe-main** | **1,358** | 641 | 736 |
| sweet | 3,515 | 2,032 | 2,307 |
| bread / pastry | 1,555 | 1,044 | 997 |
| side / snack | 402 | 282 | 271 |
| drink / sauce | 222 | 134 | 159 |
| unclassified | 2,685 | 1,562 | 1,479 |
| **Total (after cleaning)** | **14,231** | 8,171 | 8,597 |

So the owner's guess is right: **about 5,850 main or main-ish dishes**, of which **3,117 have a country** and **2,387 have a country and are well known**. The *unclassified* group also contains real mains that Wikidata simply doesn't put in a category (e.g. Mofongo, Migas, Bún chả), so these numbers are a floor, not a ceiling.

## 3. Overlap with our catalog

### Best tier per dish

| Tier | Our dishes (of 2,237) | Our mains (of 1,680) |
|---|---:|---:|
| exact | 1,038 | 745 |
| alias | 161 | 112 |
| fuzzy_high | 75 | 50 |
| **Counted as match** | **1,274 (57%)** | **907 (54%)** |
| fuzzy_review (not counted) | 283 | |
| related_contains (parent/variant link only) | 167 | |
| nothing at all | 680 | 554 |

(Mains: 745 exact + 112 alias + 50 fuzzy_high = 907.)

### Accuracy (manual check; brackets are Wilson 95% confidence intervals)

| Sample | n | Same dish | Variant | Wrong | Precision (same) | Precision (same or variant) |
|---|---:|---:|---:|---:|---:|---:|
| exact | 50 | 50 | 0 | 0 | **100%** (93–100) | 100% (93–100) |
| alias | 50 | 41 | 9 | 0 | **82%** (69–90) | 100% (93–100) |
| fuzzy_high | 50 | 45 | 2 | 3 | **90%** (79–96) | 94% (84–98) |

- Variants found in the alias sample: *Puttanesca* (our pasta) → the sauce; *Pastel (Brazilian)* → empanada; *Sambusa* → samosa; *Yen ta fo* → yong tau foo; *Patbingsu* → bingsu; *Gopchang gui* → gopchang; *Luqaimat* → lokma; *Pudim de leite* → pudim; *Zeytinyağlı enginar* → stuffed artichoke.
- Wrong fuzzy matches: Vietnamese *bún* names one letter apart (*Bún chay* and *Bún cá* → Bún chả; *Bún mọc* → Bún ốc). Rule for the pipeline: never fuzzy-match Vietnamese names; require exact or alias.
- Wrong matches seen outside the sample (Wikidata alias errors): *Plov* → Baghali polo, *Pepperpot* (Guyana) → Philadelphia pepper pot, *Encebollado* → pico de gallo, *Soba* → "Sobá" (a Brazilian dish; the Japanese noodle item is classed as an ingredient). Count-based estimate of real same-dish overlap: 1,038 × 1.00 + 161 × 0.82 + 75 × 0.90 ≈ **1,238 dishes (55%)**.

### By meal role

| Our meal_role | Dishes | Matched | % | (WorldCuisines %) |
|---|---:|---:|---:|---:|
| **main** | 1,680 | **907** | **54%** | 23% |
| snack | 166 | 103 | 62% | 51% |
| dessert | 140 | 108 | 77% | 43% |
| side | 102 | 62 | 61% | 39% |
| small plate | 98 | 56 | 57% | 34% |
| seasonal | 51 | 38 | 75% | 47% |

### By region (matched %, sorted by size)

China 49% · India 40% · Italy 51% · **Japan 81%** · United States 65% · Mexico 50% · **Korea 78%** · France 60% · CEE & Balkans 72% · Iberia 57% · Malaysia/Singapore/Indonesia 68% · Brazil & Southern Cone 67% · North Africa 54% · **Other South Asia 28%** · Turkey 73% · Thailand 57% · West Africa 64% · Levant 49% · Vietnam 45% · German-speaking 70% · Andean 53% · Caribbean 55% · Greece & Cyprus 63% · East Africa 49% · UK & Ireland 71% · Philippines 61% · Central Asia & Caucasus 65% · Iran 42% · Diaspora & fusion 59% · Nordic 50% · Southern & Central Africa 55% · Myanmar/Cambodia/Laos 48% · Gulf/Iraq/Yemen 47% · Central America 56% · **Oceania & Pacific 22%** · Canada 64%.

Weakest: Oceania & Pacific, Other South Asia (Sri Lanka, Bangladesh, Nepal…), Iran, India, Vietnam. These are exactly where names are transliterated many ways, so they will need alias work or a second source.

### Wikidata + WorldCuisines together

| | All our dishes | Our mains |
|---|---:|---:|
| matched in WorldCuisines | 623 | 382 |
| matched in Wikidata | 1,274 | 907 |
| matched in both | 515 | |
| **matched in at least one** | **1,382 (62%)** | **974 (58%)** |

WorldCuisines adds only 108 dishes that Wikidata doesn't already cover.

## 4. What Wikidata can supplement: new main dishes

Pool of candidates = Wikidata items that are *main-like* or *maybe-main*, have a country, are well known (English Wikipedia or ≥ 3 language editions) and match none of our dishes: **1,526** (1,153 main-like + 373 maybe-main).

Manual check of 60 random candidates (`new_mains_sample.csv`):

| Verdict | Count |
|---|---:|
| usable new main dish | **47 (78%, 95% CI 66–87%)** |
| not really a main (cured-meat product, dessert, snack, side salad, a category such as "dim sum") | 11 |
| already ours under another name or a variant (Shuizhuyu = our *Water-boiled fish*; shio ramen) | 2 |

**Estimate: 1,526 × 78% ≈ 1,190 usable new mains (95% CI roughly 1,010–1,330).** Examples of good candidates: Dapanji (China), Tekwan and Manuk napinadar (Indonesia), Padak (Korea), Brathering (Germany), Bermuda fish chowder, Perdeli pilav (Turkey), Istrian stew (Croatia), Ash-e doogh (Iran), Miyar kuka (Nigeria), Caldo de costilla (Colombia), Alinazik kebab (Turkey), Tuna casserole (US).

Top countries in the candidate pool: United States 137, Japan 130, Italy 119, Indonesia 111, China 111, France 77, India 56, Korea 54, Spain 46, United Kingdom 45, Philippines 44, Germany 37, Mexico 35, Turkey 31, Austria 23, Poland 20, Portugal 18, Sweden 15, Nigeria 14, Malaysia 13.

Not yet looked at: 689 well-known *unclassified* items with a country (some are mains), and ~2,700 mains without a country (lower quality, would need a country before use).

Caveats: (1) the 78% is about "is this a main dish", not about duplicates with different names — our matcher's recall misses some translations (e.g. Shuizhuyu), so expect a few percent more duplicates at review time; (2) every new dish still needs our 17-dim flavour labels and dietary flags.

## 5. What Wikidata can check in our existing data

| Our field | Wikidata field | Use |
|---|---|---|
| country | country of origin (P495), cuisine's country | Of 1,274 matched: 995 same country, 41 same broad region, 171 Wikidata has no country, 4 we have none, **63 disagree**. About half the 63 are naming artefacts (Louisiana, Yucatán, Bengal, Guangzhou, "Ivory Coast", Goryeo, Mesoamerica, Duchy of Lorraine); the rest are real "who owns it" questions worth a look (e.g. *Nachos* US vs Mexico, *Caesar salad* Mexico vs Italy/US, *Laksa* Singapore vs Indonesia, *Roti canai* Malaysia vs India, *Hamburg steak* Japan vs Germany/US). |
| meal_role | course group from the category tree | Of our 907 matched mains: 613 main-like + 78 maybe-main (**76%**; **94%** excluding the 173 that Wikidata leaves unclassified). 17 are side/snack, 15 bread/pastry, 6 sweet — a short review list. |
| canonical_name, variant_label | English label + aliases | 161 of our dishes matched only through a Wikidata alias; aliases can feed search synonyms. |
| flavour labels (17 dims) | made from material (P186) / has part (P527) | **Possible rough check, not done yet**: e.g. ingredient "chili pepper" → chili_heat should not be 0; "coconut milk" → richness; "fish sauce" → umami. Coverage of the ingredient field among matched dishes still needs measuring. |
| dietary flags | same ingredient fields | Same idea for pork / shellfish / dairy flags (useful because dietary rules must never be violated), but Wikidata ingredient lists are incomplete, so it can only raise flags, never clear one. |

## 6. Duplicates found

- **Inside Wikidata:** 162 normalised labels are shared by two or more items (usually a generic class plus a specific item, e.g. "manti"). The tie-breaker prefers the same-country, better-known item.
- **Inside our catalog (two of our dishes hit the same Wikidata item):** *Bissara* + *Besarah*, *Kokoreç* + *Kokoretsi*, *Lentil soup* + *Mercimek çorbası*, *Mantı* + *Manti (Central Asian)* + *Mantu (Afghan)*, *Samosa* + *Sambusa*, *Kuzu kapama* + *Kapama*, *Nasi kerabu* + *Khao yam*, *Dushbara* + *Shish barak* (→ joshpara; family, not duplicate). Bissara/Besarah and Kokoreç/Kokoretsi were also flagged by WorldCuisines, so they are the strongest duplicate candidates.

## 7. Licensing

- Wikidata data: **CC0** — free to use and ship, no attribution required. We still store `source = wikidata` and the QID.
- We did not fetch Wikipedia article text (CC BY-SA) or images. If we later show Wikipedia descriptions, that text needs attribution and share-alike.
- Practical difference vs WorldCuisines: WC's licence is unstated (probably CC BY-SA), so Wikidata is the safer source for anything that ends up in the product.

## 8. Recommendation

**Yes, adopt Wikidata as the main external source for supplementing mains, and as the primary cross-check.**

1. **Keep our catalog as the master list.** Store `wikidata_qid` on the ~1,270 matched dishes (exact + alias + fuzzy_high, with the Vietnamese fuzzy rule and the four known alias errors above corrected by hand).
2. **Cross-checks in the pipeline:** country disagreement → review flag (after the name mapping); meal_role vs Wikidata course group → review flag; later, ingredient vs flavour-label sanity rules.
3. **Expansion:** turn the 1,526 candidate mains into a review queue, sorted by how well known they are and by the countries our users care about; expect ~78% to be keepable. Each accepted dish then goes through our labelling step (17 dims + dietary flags).
4. **WorldCuisines** stays as a second opinion (it confirmed the strongest duplicate candidates) but adds little coverage on top of Wikidata (108 dishes).
5. **Next measurements before building:** (a) how many matched dishes have Wikidata ingredients, and how often those ingredients contradict our labels; (b) a review of the 63 country disagreements.

## 9. Files

All paths relative to `flavor hunter/flavor-hunter/`.

| File | What it is |
|---|---|
| `data/external/wikidata/*.json`, `SOURCE.md` | Raw query results (48 files, 8.9 MB), URL, date, licence, quirks |
| `analysis/wikidata_overlap/fetch_wd.py` | Fetch script (SPARQL queries) |
| `analysis/wikidata_overlap/match_wd.py` | Cleaning, course groups, matching, stats (reuses `analysis/worldcuisines_overlap/match.py`) |
| `analysis/wikidata_overlap/record_precision.py` | Frozen samples + manual verdicts + Wilson intervals |
| `analysis/wikidata_overlap/wd_items_all.csv` | All 15,860 labelled items with course group, noise flag, countries, ingredients |
| `analysis/wikidata_overlap/matches.csv` | **Match table**: best pair per our dish and per Wikidata item, tiers 1–4 (2,242 rows) |
| `analysis/wikidata_overlap/unmatched_ours.csv` | **680** of our dishes with no tier 1–4 match (+ `related_wd_label`) |
| `analysis/wikidata_overlap/unmatched_wd.csv` | **12,079** cleaned Wikidata items with no tier 1–4 match, most-known first (filter `course_group` in main_like/maybe_main for the candidate pool) |
| `analysis/wikidata_overlap/related_contains.csv` | 167 parent/variant links |
| `analysis/wikidata_overlap/precision_sample.csv`, `new_mains_sample.csv`, `precision_summary.csv` | The 210 hand-checked rows and the precision table |
| `analysis/wikidata_overlap/candidate_pairs_all.csv`, `stats.json` | Every candidate pair; all counts and cross-tabs |

Re-run (from `flavor hunter/flavor-hunter/`):

```bash
python3 -I analysis/wikidata_overlap/fetch_wd.py data/external/wikidata
```

```bash
uv run --project analysis --with rapidfuzz==3.14.7 python -I analysis/wikidata_overlap/match_wd.py
```

```bash
analysis/.venv/bin/python -I analysis/wikidata_overlap/record_precision.py
```

Caveats: Wikidata changes daily, so a re-fetch will shift counts slightly; the course groups come from Wikidata's own category tree, which has errors (e.g. *Arancini* sits under confectionery); precision figures come from 50–60-row samples.

## Revision 2026-12-18: country comparison

The country check now compares each place as the sources name it: one historic-state label was removed from
`WD_SYN` in `match_wd.py`, and the companion WorldCuisines matcher it reuses dropped its place grouping (see that
report's revision). The Wikidata query service has changed since 2026-12-17, so a re-run no longer reproduces the
committed `stats.json` exactly; the effect of this change alone was measured by running the old and the new code
on the same current Wikidata files:

| | Old code | New code |
|---|---|---|
| Candidate pairs and tiers, best pair per dish and per item | | identical |
| Best `exact` / `alias` / `fuzzy_high` pairs for our dishes | 1,038 / 161 / 74 | 1,038 / 161 / 74 |
| Pairs whose country label changed | – | 1 (`fuzzy_review`, same country → different; not counted as overlap) |
| Changed pairs inside the hand-checked precision sample | – | 0 |

No figure in this report changes. The committed outputs (`stats.json`, `precision_*.csv`) stay those of the
2026-12-17 snapshot the report describes.
