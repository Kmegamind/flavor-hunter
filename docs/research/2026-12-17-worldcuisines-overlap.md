# WorldCuisines food-kb vs our dish catalog — overlap check

Date: 2026-12-17 (country comparison revised 2026-12-18, see the end) · Our catalog: `dishdn/dishes_v2_llm_draft_master.csv` (2,237 dishes) · External: WorldCuisines `food-kb` (2,414 dishes, text columns only)

## 1. What was done

1. **Fetched** WC `food-kb` text columns (name, alias, categories, cuisines, area, countries, regions, description) for all 2,414 rows from the Hugging Face datasets-server API. No images, no parquet. Details and caveats: `flavor-hunter/data/external/worldcuisines/SOURCE.md`.
2. **Matched** every one of our dishes against every WC dish (Python, `rapidfuzz`), in tiers:

   | Tier | Rule |
   |---|---|
   | `exact` | Same name after normalising (lower-case, accents removed, punctuation removed, spaces ignored, so "Hot pot" = "Hotpot", "Hachée" = "Hachee") |
   | `alias` | One of our alternative spellings (name without the bracket part, parts split by "/", name + variant label) equals the WC name **or one of WC's listed aliases** |
   | `fuzzy_high` | String similarity ≥ 90/100 **and** the countries agree (e.g. "Empanadas"/"Empanada", "Siu mai"/"Shumai") |
   | `fuzzy_review` | Similarity 80–90, or ≥ 90 but countries disagree |
   | `related_contains` | Not the same dish: one name's words are contained in the other's ("Risotto alla milanese" ↔ "Risotto"), same country. Reported separately, **never counted as overlap**. |

   Country was used as a tie-breaker (when several WC rows fit, the one from the same country wins) and as a sanity check. Our country comes from the prototype's per-dish `co` code (`pkg/data/fh-data.extracted.json`); where the two datasets file the same area under different countries (e.g. England / Scotland / Wales vs the UK), countries were compared at the coarser level, because the two datasets draw those lines differently.
3. **Checked by hand** a random sample of 50 pairs per tier (250 pairs) and labelled each one *same dish*, *variant* (parent/child or regional version of the same dish), *component* (WC row is only an ingredient of our dish) or *wrong*.
4. **Recall spot check:** 40 random dishes we left unmatched were compared against their three most similar WC names by eye.

## 2. Headline numbers

### Best tier per dish

| Tier | Our dishes (of 2,237) | WC dishes (of 2,414) |
|---|---:|---:|
| exact | 497 | 497 |
| alias | 71 | 67 |
| fuzzy_high | 55 | 53 |
| **Counted as match (exact + alias + fuzzy_high)** | **623 (27.8%)** | **617 (25.6%)** |
| fuzzy_review (not counted) | 139 | 194 |
| unmatched (no pair in tiers 1–4) | 1,475 | 1,603 |
| …of which have only a `related_contains` link | 118 | 99 |

(The two sides differ slightly because a few of our dishes point at the same WC row, see §6.)

### How accurate are the tiers? (manual check, 50 random pairs each)

| Tier | Same dish | Variant | Component only | Wrong | Precision (same dish) | Precision (same or variant) |
|---|---:|---:|---:|---:|---:|---:|
| exact | 50 | 0 | 0 | 0 | **100%** (95% CI 93–100) | 100% (93–100) |
| alias | 39 | 10 | 0 | 1 | **78%** (65–87) | 98% (90–100) |
| fuzzy_high | 45 | 3 | 0 | 2 | **90%** (79–96) | 96% (87–99) |
| fuzzy_review | 4 | 6 | 0 | 40 | 8% (3–19) | 20% (11–33) |
| related_contains | 4 | 29 | 17 | 0 | 8% (3–19) | 66% (52–78) |

Obvious false or loose matches found in the samples:

- alias: *Mac and cheese → Kraft Dinner* (a brand, wrong); variants rather than the same dish: *Hachis parmentier → Shepherd's pie*, *Quiche lorraine → Quiche*, *Thukpa → Thenthuk*, *Gulai kambing → Goat curry*, *Halwa (Somali) → Halva*, *Manti (Central Asian) → Manti* (Turkish/Armenian), *Puff-puff → Mandazi*, *Mondongo → Menudo*, *Bak chor mee → Mee pok*, *Black cake → Rum cake*.
- fuzzy_high: *Bún mọc → Bún ốc* (different soups), *Mechouia* (Tunisian grilled salad) → *Méchoui* (roast lamb).
- fuzzy_review is mostly noise: *Lahmacun → Laghman*, *Raita → Paratha*, *Raclette → Galette*, *Beryani (Isfahan) → Biryani*, *Steak and ale pie → Steak and kidney pie*… The few correct ones (*New York cheesecake*, *Khao pad → Khao Phat*, *Jamaican beef patty*, *Alfajores*) are spelling variants.
- WC alias data has its own errors, e.g. WC lists *Kuy teav* (Cambodian noodle soup) as an alias of *Pad thai*.

**Estimated true overlap** (each tier's count × its "same dish" rate): 497×1.00 + 71×0.78 + 55×0.90 + 139×0.08 ≈ **613 of our dishes (27%) exist in WC as the same dish**; ≈ 648 (29%) if regional variants count.

**Recall:** in the 40 unmatched dishes checked by eye, **none** had a same-dish WC row that the matcher missed; 4 had a parent/variant row (*Gyros pita → Gyros*, *Rajma chawal → Rajma*, *Moqueca baiana → Moqueca*, *Chinese-American chow mein → Chow mein*), two of which the `related_contains` tier already caught. So the low overlap is real, not a matching failure: most of our dishes simply are not in WC (e.g. *Tiramisu*, *Adobo*, *Barbacoa*, *Adana kebap*, *Mohinga*, *Beef Wellington*, *Pastitsio* are all absent from WC).

## 3. Overlap by region and by meal role

### Our dishes by `meal_role` (matched = exact + alias + fuzzy_high)

| meal_role | Dishes | Matched | % |
|---|---:|---:|---:|
| **main** | **1,680** | **382** | **23%** |
| snack | 166 | 84 | 51% |
| dessert | 140 | 60 | 43% |
| side | 102 | 40 | 39% |
| small plate | 98 | 33 | 34% |
| seasonal | 51 | 24 | 47% |

Mains — the thing the product recommends — have the **lowest** overlap. WC leans towards breads, pastries, sweets and street snacks.

### Our dishes by region (sorted by size)

| Region | Dishes | Matched | % | | Region | Dishes | Matched | % |
|---|---:|---:|---:|---|---|---:|---:|---:|
| China | 168 | 39 | 23% | | Thailand | 60 | 9 | 15% |
| India | 156 | 29 | 19% | | West Africa | 59 | 16 | 27% |
| Italy | 121 | 18 | 15% | | Levant | 57 | 13 | 23% |
| Japan | 97 | 58 | **60%** | | Vietnam | 55 | 10 | 18% |
| United States | 94 | 23 | 24% | | German-speaking | 54 | 15 | 28% |
| Mexico | 92 | 40 | 43% | | Andean | 53 | 10 | 19% |
| Korea | 83 | 26 | 31% | | Caribbean | 47 | 15 | 32% |
| France | 81 | 18 | 22% | | Greece & Cyprus | 41 | 5 | **12%** |
| Central/Eastern Europe & Balkans | 80 | 35 | 44% | | East Africa | 41 | 14 | 34% |
| Iberia | 74 | 23 | 31% | | UK & Ireland | 41 | 16 | 39% |
| Malaysia, Singapore, Indonesia | 73 | 31 | 42% | | Philippines | 41 | 14 | 34% |
| Brazil & Southern Cone | 67 | 14 | 21% | | Central Asia & Caucasus | 40 | 15 | 38% |
| North Africa | 65 | 22 | 34% | | Iran | 40 | 12 | 30% |
| Other South Asia | 64 | 11 | 17% | | Diaspora & fusion | 37 | 6 | 16% |
| Turkey | 60 | 15 | 25% | | Nordic | 34 | 5 | 15% |
| Southern & Central Africa | 33 | 17 | **52%** | | Myanmar, Cambodia, Laos | 31 | 9 | 29% |
| Gulf, Iraq, Yemen | 30 | 6 | 20% | | Central America | 27 | 5 | 19% |
| Oceania & Pacific | 27 | 5 | 19% | | Canada | 14 | 4 | 29% |

Best covered: Japan (60%), Southern & Central Africa (52%), CEE & Balkans, Mexico, Malaysia/Singapore/Indonesia (42–44%). Worst: Greece (12%), Italy, Thailand, Nordic (15%), Diaspora (16%), Other South Asia (17%).

### WC dishes by UN sub-region (WC's `region1`)

| WC region1 | WC dishes | Matched | % |
|---|---:|---:|---:|
| Eastern Asia | 375 | 117 | 31% |
| South Eastern Asia | 331 | 76 | 23% |
| Southern Europe | 216 | 50 | 23% |
| Western Europe | 200 | 39 | 20% |
| Northern Europe | 199 | 20 | 10% |
| Southern Asia | 172 | 54 | 31% |
| Northern America | 169 | 22 | 13% |
| Western Asia | 133 | 41 | 31% |
| Central America | 120 | 49 | 41% |
| Global | 96 | 9 | 9% |
| Eastern Europe | 86 | 23 | 27% |
| Caribbean | 59 | 24 | 41% |
| South America | 60 | 19 | 32% |
| Africa (all 5 sub-regions) | 162 | 65 | 40% |
| Australia and New Zealand | 30 | 7 | 23% |
| Central Asia | 6 | 2 | 33% |

### WC dishes by course (WC has no course field; this is our guess from `coarse_categories`)

| WC course guess | WC dishes | Matched | % |
|---|---:|---:|---:|
| main-like (meat, stew, soup, rice, noodle, curry, fish, …) | 1,087 | 383 | 35% |
| other (bread, pastry, snack, side, salad, condiment, …) | 951 | 179 | 19% |
| sweet (dessert, cake, cookies, sweets, …) | 376 | 55 | 15% |

## 4. What WC has that we lack, and the reverse

**WC dishes with no match: 1,603.** By course guess: 710 "other" (mostly bread and pastry), 603 main-like, 290 sweet. Most common categories among them: bread 241, pastry 219, dessert 160, snack 155, rice 127, meat 107, stew 77, soup 52.

Top countries of unmatched WC dishes (first listed country): United States 123, Japan 88, China 87, Indonesia 76, Philippines 73, Global 64, France 61, United Kingdom 53 (+ England 42), Mexico 50, Italy 49, Spain 44, India 42, Germany 37, Russia 27.

Top countries of **unmatched main-like** WC dishes — the realistic expansion pool for us: **Indonesia 47**, Japan 43, United States 37, China 34, **Philippines 31**, Spain 25, Italy 19, India 19, France 17, United Kingdom 16, Mexico 14, **Myanmar 12**, Korea 12. Examples: Nasi liwet, Soto Bandung, Kabab koobideh, Zrazy, Katiya, Concoction rice, Seco, Caparrones, Akhni, Ekwang.

**Our dishes with no match: 1,475**, of which **1,195 are mains**. They are spread across every region (see the table above); in absolute numbers the largest gaps (dishes not matched in tiers 1–3) are China (129), India (127), Italy (103), United States (71), Korea (57), France (63), Thailand (51). Typical examples: Tiramisu, Adobo, Paella valenciana (WC has only "Paella"), Kottu roti, Pempek, Jokbal, Tartiflette, Barbacoa, Beef Wellington. Many are well-known dishes, so WC is **not** a complete reference even for famous dishes.

## 5. Which fields can actually be compared

| Our field | WC field | Comparable? | What we saw on the 623 matched pairs |
|---|---|---|---|
| country (`co` / region) | `countries`, `area` | **Yes, best field** | 582 same country, 13 same UN sub-region, 4 WC "Global", 4 we have no country, **20 disagree** |
| `region` / `subregion` | `region1` (UN sub-region), `area` (cities/provinces) | Partly. Our regions are cuisine groupings ("Levant", "Iberia"); WC's are UN geography. `area` sometimes matches our subregion (e.g. Surabaya, Jakarta). | Mapped via country, not compared directly |
| `meal_role` | `coarse_categories` (no course field) | **Roughly** | Our *main* ↔ WC main-like: 326 of 382 agree (85%); 55 of our mains are WC "other" (bread/pastry/snack, e.g. sandwiches, savoury pies). Our *dessert* ↔ WC sweet: 33 of 60; 26 of our desserts sit in WC "other" (sweet breads/pastries). Useful as a flag, not a rule. |
| `canonical_name`, `variant_label` | `name`, `alias` (with language tags) | **Yes** | WC aliases are the main win: 71 of our dishes only match through a WC alias. WC aliases can be imported as search synonyms after review. |
| 17-dim flavour vector, dietary flags | — | **No** | WC has no taste or ingredient-tag fields. `text_description` (free text, CC BY-SA) could feed a later ingredient/LLM check, but that is a separate project. |

The 20 country disagreements (useful review list; most are genuine "who owns this dish" cases, a few may be our errors):

| Our dish | Our country | WC country |
|---|---|---|
| Chimichanga | United States | Mexico |
| Egg foo young | United States | China |
| Arroz con pollo | Cuba | Spain |
| Kig ha farz | France | United Kingdom (*likely WC error: it is Breton*) |
| Arroz negro | Spain | Mexico (*likely WC error*) |
| Feijoada | Brazil | Portugal |
| Kuurdak | Kyrgyzstan | Kazakhstan |
| Mujaddara | Lebanon | Iraq |
| Bacon and egg pie | New Zealand | England |
| Kibbeh nayyeh | Lebanon | Syria |
| Makroudh | Tunisia | Saudi Arabia |
| Trdelník | Czechia | Hungary |
| Apple pie | United States | England |
| Mondongo → Menudo | Colombia | Mexico; Spain; United States |
| Manti (Central Asian) → Manti | Uzbekistan | Turkey; Armenia |
| Tavuk şiş → Shish taouk | Türkiye | Balkan countries |
| Thareed → Tharid | UAE | Saudi Arabia |
| Jacket potato → Baked potato | United Kingdom | Peru |
| Kremšnita → Cremeschnitte | Slovenia | Austria; Hungary |
| Halwa (Somali) → Halva | Somalia | (8 countries) |

Lesson: WC's country is **one opinion**, not ground truth. Cross-validation should raise a flag for a human, not overwrite our value.

## 6. Duplicates found

- **Inside WC:** no two WC rows share the same normalised name. WC does have overlapping concepts (e.g. "Chicken curry" vs "Goat curry", "Kibbeh" vs "Kibbeh nayyeh") but those are parent/child, not duplicates.
- **Inside our catalog (exact names):** none — all 2,237 names are distinct after normalising.
- **Inside our catalog (found via WC):** 13 WC rows are the best strong match for **two** of our dishes. These are candidate duplicates or sibling links to review:
  - Likely the **same dish twice**: *Bissara* + *Besarah* (Egypt), *Börek* + *Burek*, *Tashreeb* + *Thareed* (both → Tharid), *Mantı* + *Manti (Central Asian)*.
  - Same dish under two national names (keep both, link as siblings): *Akara* + *Acarajé*, *Kheer* + *Payasam*, *Nasi kerabu* + *Khao yam*, *Khao tom* + *Num ansom*, *Alloco* + *Dodo*.
  - Loose (WC alias too broad, keep separate): *Mandazi* + *Puff-puff*, *Menudo* + *Mondongo*, *Shepherd's pie* + *Hachis parmentier*, *Pad thai* + *Kuy teav* (WC alias error).
- **Our `near_duplicates_v2.csv` (46 pairs) vs WC:** WC confirms both sides as separate dishes for several "sibling" pairs (Trdelník / Kürtőskalács, Tiropita / Banitsa, Pineapple bun / Melon pan, Purin / Flan, Pan de muerto / Rosca de reyes — all are separate WC rows), supporting "link, don't merge". For the one "merge (identical dish)" pair (*Sticky rice* / *Lao sticky rice*) WC has neither, so it gives no evidence.

## 7. Licensing notes

- The `food-kb` dataset card **declares no licence** (checked via the HF API on 2026-12-17). The sibling datasets `worldcuisines/vqa` and `vqa-v1.1` are **CC BY-SA 4.0**, and the text is Wikipedia-derived (CC BY-SA). Treat food-kb as CC BY-SA 4.0 until the authors say otherwise.
- Practical meaning: using WC **names and countries as matching keys / validation signals** is low risk. **Copying WC descriptions or alias lists into the product** means attributing WorldCuisines + Wikipedia and releasing that derived text under CC BY-SA. Keep a `source = worldcuisines` column on anything we import so it can be removed or attributed later.
- Images are licensed per file. We did not download any; do not do so without checking each file's licence column.
- Wikidata (the planned second source) is CC0, which is simpler for anything shipped in the product.

## 8. Recommendation

**(a) Cross-validate our labels against WC — yes, as a spot check on ~620 dishes, not as a full validation.**
- What it can check: does the dish exist outside our LLM output, which country it belongs to, rough course (main vs sweet vs bread/snack), and alternative names.
- What it cannot check: the 17 flavour dimensions and dietary flags (WC has no such data). For those we still need human raters or another source.
- Value already found: 20 country disagreements, ~4 likely duplicates and ~5 sibling pairs inside our catalog, ~55 mains that WC files as bread/pastry/snack (worth a meal_role look), and 71 alias links our catalog lacked.

**(b) Use WC as the canonical ingest source with our 17-dim labels on top — no, not on its own.**
- 66% of our dishes (1,195 of 1,680 mains) are not in WC, so making WC the master list would throw most of our catalog away or leave it "orphaned".
- WC's 1,603 extra dishes are mostly bread, pastry and sweets; only ~600 look like mains, and WC has no course field to filter them reliably.
- The licence is unstated.

**Suggested pipeline shape:**
1. Keep **our catalog as the master list** (one row per dish concept, our IDs).
2. Ingest WC as the **first external reference source**: store `wc_row_idx`, WC name, aliases and countries on the ~620 matched dishes (`exact` + `alias` + `fuzzy_high`; review the 71 alias + 55 fuzzy_high pairs once by hand — about 15 minutes — and drop `fuzzy_review` entirely).
3. Add automatic checks: country disagreement → review flag; meal_role vs WC course disagreement → review flag.
4. Use the ~600 unmatched main-like WC dishes (strongest in Indonesia, Japan, US, China, Philippines, Myanmar) as an **expansion candidate list**; new dishes still need our 17-dim labels.
5. Add **Wikidata** next as the second reference source (CC0, ~20k candidates, multilingual labels); the same matcher can be reused.

## 9. Files

All paths relative to `flavor hunter/flavor-hunter/`.

| File | What it is |
|---|---|
| `data/external/worldcuisines/food_kb_text.json`, `.csv` | Raw WC text columns, 2,414 rows |
| `data/external/worldcuisines/SOURCE.md` | URL, fetch date, row count, format quirks, licence caveats |
| `analysis/worldcuisines_overlap/fetch_wc.py` | Fetch script (text columns only) |
| `analysis/worldcuisines_overlap/match.py` | Matching script (tiers, country check, stats) |
| `analysis/worldcuisines_overlap/record_precision.py` | Draws the 250-pair sample and records the manual verdicts |
| `analysis/worldcuisines_overlap/matches.csv` | **Match table**: best pair per our dish and per WC dish, tiers 1–4 (884 rows), with tier, score, country agreement, both sides' fields, `is_best_for_ours` / `is_best_for_wc` |
| `analysis/worldcuisines_overlap/unmatched_ours.csv` | **1,475** of our dishes with no tier 1–4 match (+ `related_wc_name` where a parent/variant WC row exists) |
| `analysis/worldcuisines_overlap/unmatched_wc.csv` | **1,603** WC dishes with no tier 1–4 match (+ course guess, `related_our_name`) |
| `analysis/worldcuisines_overlap/related_contains.csv` | Parent/variant links (tier 5, 145 rows), not counted as overlap |
| `analysis/worldcuisines_overlap/candidate_pairs_all.csv` | Every candidate pair considered (1,132) |
| `analysis/worldcuisines_overlap/precision_sample.csv`, `precision_summary.csv` | The 250 hand-checked pairs and the precision table |
| `analysis/worldcuisines_overlap/stats.json` | All counts and cross-tabs used above |

To re-run (from `flavor hunter/flavor-hunter/`):

```bash
uv run --project analysis --with rapidfuzz==3.14.7 python -I analysis/worldcuisines_overlap/match.py
```

```bash
analysis/.venv/bin/python -I analysis/worldcuisines_overlap/record_precision.py
```

Caveats: our catalog is an LLM draft, so "our country" is itself unvalidated; the WC course guess is a keyword mapping made for this report; precision figures come from 50-pair samples (the brackets in §2 are Wilson 95% confidence intervals).

## Revision 2026-12-18: country comparison

The country check now compares each place as the two sources name it; the only grouping left in `match.py` is
England / Scotland / Wales with the UK. Re-run with the same inputs (rapidfuzz 3.14.7, the version the pipeline pins):

| | Before | After |
|---|---|---|
| Matched pairs (tiers 1–4), tier of each pair, best pair per dish | 884 | 884, identical |
| Our unmatched dishes / WC unmatched dishes | 1,475 / 1,603 | identical |
| Country agreement on the 623 strong pairs (tiers 1–3): same country / same UN sub-region | 585 / 10 | 582 / 13 |
| `fuzzy_review` pairs: same country / same UN sub-region | 51 / 10 | 49 / 12 |
| Pairs in the hand-checked precision sample whose country label changed | – | 0, so precision is unchanged |

Country is only a tie-breaker and a sanity check, so no match, tier or precision figure in this report changed.
`record_precision.py` was not re-run: its verdicts are tied to the sample drawn on 2026-12-17.
