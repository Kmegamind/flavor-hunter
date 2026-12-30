# Flavor Hunter dish catalog (seed data)

Our own dish library: 2,237 dishes from 151 countries in 36 cuisine regions, each with a 17-dimension flavour and
texture profile, a status for 10 dietary rules, and an ingredient structure (`flavour_grammar`).
It is the master data of the [data pipeline](../../../pipeline/README.md): `pipeline/config.toml` points at these
files by default, so a fresh clone runs end to end without any private input.

**Every label is an LLM draft. Nothing here has been validated by people yet.** Read
[Provenance](#provenance) and [Known limitations](#known-limitations) before you rely on it.

| File | Size | Contents |
|---|---:|---|
| `dishes.csv` | 1,977,798 bytes | one row per dish, 2,237 rows, 41 columns (UTF-8, comma-separated, header row) |
| `catalog-meta.json` | 1,123,513 bytes | data extracted from our prototype app: per-dish ISO country codes, region list, regional priors |

sha256 (the pipeline's data-quality report records the same hash on every run):

```
ec884148e4abf40704f51a3fabbe900dabe52a7b4bac6b83f014ab1f17e49860  dishes.csv
206351953e8f782efc9711351f507a54e4d3633910616cfddfc55233162cc870  catalog-meta.json
```

`catalog-meta.json` is a byte-identical copy of the original `fh-data.extracted.json`. `dishes.csv` started as a
byte-identical copy of `dishes_v2_llm_draft_master.csv` (sha256 `2dc56d68…dd8a42`, 1,977,754 bytes) and has since
changed only as listed in the [Changelog](#changelog). Do not edit it in place: a new label version is a new,
reviewed commit that bumps `label_version` on the rows it changes and adds a changelog entry here.

## Row counts

| Breakdown | Count |
|---|---:|
| Dishes (rows) | 2,237 |
| `meal_role`: main / snack / dessert / side / small plate / seasonal | 1,680 / 166 / 140 / 102 / 98 / 51 |
| `gated` = True (acquired-taste dishes) | 126 |
| Regions (`region`) | 36 |
| Dishes with an ISO country code (from `catalog-meta.json`) | 2,230 (151 countries); 7 have none |
| Rows rejected by the pipeline's validation (`catalog_rejects.csv`) | 0 |

## Column dictionary: `dishes.csv`

### Identity and placement

| Column | Type | Meaning |
|---|---|---|
| `dish_id` | text, unique | `<area>-<country/region>-<nnn>/<variant>`, e.g. `EA-JP-044/ref`. `/ref` is the reference version of a concept (2,236 rows); one row has a named variant (`/tonkotsu`). |
| `concept_id` | text | the part before `/`; the dish concept the row belongs to |
| `canonical_name` | text | English display name, e.g. `Daifuku` |
| `variant_label` | text, may be empty | the specific version rated, e.g. `anko`, `Seoul street` (264 distinct values) |
| `region` | text | one of 36 cuisine regions, e.g. `Japan`, `Levant`, `Gulf, Iraq, Yemen` |
| `subregion` | text | finer origin, e.g. `Sichuan`, `Seoul`, or `National` |
| `meal_role` | enum | `main`, `snack`, `dessert`, `side`, `small plate`, `seasonal`. The app's Today screen recommends mains only. |
| `batch` | text | labelling batch the row was drafted in (22 batches, e.g. `b06_japan_korea`) |

### Labelling status

| Column | Type | Meaning |
|---|---|---|
| `rating_source` | text | how the labels were made. Always `llm_draft` in this release. |
| `label_version` | text | label schema and calibration version of the row: `v2.0.2-draft` (2,224 rows), `v2.0.3-draft` (12 rows relabelled in [#128](#changelog)) or `v2.0.4-draft` (1 row corrected in Batch B, [#379](#changelog)). |
| `gated` | `True` / `False` | acquired-taste or extreme dish (e.g. strongly fermented fish); the app shows it only after the user signals openness |
| `eligible_after_consensus` | `True` / `False` | flag from the labelling workflow: whether the dish is planned to become servable once human consensus labels exist. Not used by the pipeline yet. |

### The 17 flavour and texture dimensions

All 17 are numbers in [0, 1] (0 = absent, 1 = as strong as it gets), drafted on a 0.05 grid. No value is missing.
Order below is the vector order used by the app.

| Group | Columns |
|---|---|
| Taste | `sweet`, `salty`, `sour_citrus`, `sour_ferment`, `umami`, `richness` (fat and mouthfeel) |
| Trigeminal | `chili_heat` |
| Aroma | `warm_earthy_spice`, `herbaceous_green`, `allium_pungent` |
| Texture | `hardness`, `elasticity`, `fracturability`, `adhesiveness_viscosity` |
| Temperature | `serving_temp`: 0 = frozen (about -5 °C), 0.25 = fridge, 0.5 = room, 0.75 = warm, 1 = steaming (75 °C and up) |
| Acquired | `funky_ferment`, `bitter` |

### Dietary status (10 rules)

Columns: `veg_status` (vegetarian), `vegan_status`, `gluten_status` (gluten-free), `dairy_status` (dairy-free),
`peanut_status`, `treenut_status`, `sesame_status`, `fish_status`, `pork_status` (no pork), `halal_status`.

Each holds one of five values, from least to most compatible:

| Value | Meaning | Served to a user with that rule? |
|---|---|---|
| `not_compatible` | the dish as rated contains it / violates the rule | never |
| `variant_only` | the rated version violates the rule; a compatible variant exists | never |
| `unknown` | composition not known well enough | never (fail closed) |
| `omit_on_request` | compatible if the kitchen leaves out an optional ingredient | vegetarian, vegan and no-pork only, with an "ask for it without…" note; never for allergens or halal |
| `compatible` | compatible as rated | yes |

The app uses 13 rules. Shellfish, egg and soy have no column here; the pipeline adds them as `unknown` for every
dish, so those dishes are hidden from users with those rules until they are labelled. See
[`docs/features/07-dietary-safety.md`](../../../docs/features/07-dietary-safety.md).

### Ingredients

| Column | Type | Meaning |
|---|---|---|
| `hidden_ingredient_risks` | text, may be empty | free-text note of ingredients a diner may not expect, e.g. `Fish paste; curry paste may contain shrimp` |
| `flavour_grammar` | JSON object | the dish's ingredient structure in three tiers (below) |

`flavour_grammar` has exactly three keys, `base`, `body` and `accent`, each a list of items
`{"ingredient": str, "prominence": 0-1, "drives": [dimension names], "optional": bool}` (`optional` may be absent,
meaning false):

- `base`: cooked in from the start; fats, stocks, pastes, aromatic bases, the starch the dish is built on.
- `body`: what the dish is named for and its bulk: protein, main vegetable, legume, noodle.
- `accent`: added at the end or at the table, or a small high-impact top note: herbs, citrus, garnish, condiment.
- `drives` names the flavour dimensions the ingredient is mainly responsible for; it feeds the "Why this" text.

## `catalog-meta.json`

A JSON object extracted from our prototype app. The pipeline reads only `dishes[].i` (dish id) and
`dishes[].co` (ISO 3166-1 alpha-2 country code); the rest is kept so the file stays byte-identical to the source.

| Key | Contents |
|---|---|
| `dishes` | 2,236 compact dish records (`i` = `dish_id`, `c` = `concept_id`, `n` = name, `v` = variant, `co` = country code, `x` = the 17 dimensions × 100, plus prototype-internal fields) |
| `countries` | 155 ISO codes → country names |
| `dims` | the 17 dimension names, in vector order |
| `regions` | the 36 region names |
| `family` | region → cuisine family used by the prototype |
| `priors` | region → per-dimension prior parameters used by the prototype for cold-start taste profiles |
| `stats` | per dimension, [mean, standard deviation] over the catalog |

## `dish_origins.csv` (#210)

Reviewed origin data for dishes whose catalog placement did not say where they were created. Today it holds the
37 dishes of the former "Diaspora & fusion" cuisine region and 6 older dishes that had no catalog place (#306,
AC-11-65, 2026-12-28); each row gives the place where the dish was created (or, for `shared`, keeps the catalog place
and lists every place it is eaten across). A `shared` row with an empty `place_code` for a dish with no catalog place
keeps the code empty and sets `country_source = shared` (AC-11-61); the research country-code side file never
overrides it. `dishes.csv` is not edited:
the pipeline reads this file next to it, sets the dish's `country_code` (and `subregion`, when given) with
`country_source = dish_origins`, and loads the kind and places into `raw.dish_origins` (source `curated`). Dish ids
never change, so favourites, meal logs and stamps keep pointing at the same dish.

| Column | Meaning |
|---|---|
| `dish_id` | A catalog dish id |
| `place_code` | ISO 3166 alpha-2 code of the place where the dish was created; empty = keep the catalog place |
| `subregion` | Finer place (city) to show, or `National`; empty = keep the catalog value |
| `origin_kind` | `traditional`, `fusion`, `diaspora`, `modern` or `shared` |
| `inspired_by` | Place codes separated by `;`: the places whose cooking the dish draws on; for `shared`, the places it is eaten across (at least 2, including `place_code` when there is one), in the order the app lists them. Empty when no single place can be named |
| `source` | Always `curated` |
| `version` | Date of the reviewed edit |
| `note` | Why a row is `shared` or names no place |

Rows carry no story or blurb: those come from the one-time LLM draft (`flavor_pipeline/origin_draft.py`) after the
owner's spot check, with the kind and places of this file fixed in the prompt. The 2026-12-20 rows were drafted by
an AI coding agent from the catalog's `subregion` notes and are pending the owner's review. Where more than one place
or community is credited with a dish, the row is `shared` or names no inspiration; it never picks one.

## Provenance

- Drafted by a large language model in 22 regional batches, then recalibrated (label version `v2.0.2-draft`);
  every row has `rating_source = llm_draft`. 12 dietary statuses were then corrected by hand (`v2.0.3-draft`),
  and 1 more in Batch B (`v2.0.4-draft`); see the [Changelog](#changelog).
- **Not yet validated by people.** Human annotation studies are planned; until then, treat every number as what
  the model wrote, not as what the food tastes like.
- The statistical audit of the 17 dimensions is in
  [`docs/research/2026-12-17-17-dim-audit.md`](../../../docs/research/2026-12-17-17-dim-audit.md): two dimensions
  are close to uninformative and `hardness` is mostly a rule class written as a number.
- External cross-checks: [`docs/research/2026-12-17-worldcuisines-overlap.md`](../../../docs/research/2026-12-17-worldcuisines-overlap.md)
  and [`docs/research/2026-12-17-wikidata-overlap.md`](../../../docs/research/2026-12-17-wikidata-overlap.md).
- Contains no personal data: no user data, no interview content.

## Known limitations

- All labels are LLM drafts (see above). Dietary statuses in particular must not be treated as verified
  allergen information; the app fails closed on `unknown`, but a wrong `compatible` would not be caught by the data
  alone. Since #128 the pipeline's `dbt build` fails when a label contradicts one of the dish's own required
  ingredients (as listed in `flavour_grammar` and matched by the ingredient lexicon); a wrong `compatible` whose
  ingredients do not reveal it is still not caught.
- Shellfish, egg and soy statuses are missing (added as `unknown` by the pipeline).
- 7 dishes have no country code: 6 have no `co` in `catalog-meta.json`, and `SEA-MCL-027/ref` has no record there
  at all (2,236 records for 2,237 rows).
- Open review items: a candlenut allergen sign-off, 3 ingredient-flag discrepancies, a few likely duplicate dishes,
  and 20 country conflicts with WorldCuisines (see [`docs/known-issues.md`](../../../docs/known-issues.md)).
- Values are quantised to 0.05 and some dimensions use only a handful of levels (see the audit).
- Dish names are English renderings; spellings and transliterations vary.

## Changelog

### v2.0.4-draft (2026-12-29, Batch B, #379)

A labelled gluten `compatible` contradicted a soy sauce in the dish's own required ingredients (the soy-sauce match of
`docs/features/11-data-model.md` AC-11-85, listed by the warn test `warn_gluten_compatible_with_soy_sauce_match` and
confirmed as plain soy sauce by the coordinator, decision D6). It was changed from `compatible` to `not_compatible`,
and `label_version` on that row was bumped from `v2.0.2-draft` to `v2.0.4-draft`. No other row or column changed.
`dishes.csv`: 1,977,794 → 1,977,798 bytes, sha256 `8433cefc…81c0b2d8` → `ec884148…f17e49860`. (The size and sha256
listed above before this change, 1,977,802 bytes and `4b4cdb2f…a3ae67c`, were already behind the file on `main`,
1,977,794 bytes and `8433cefc…81c0b2d8`; this entry starts from the file as it was.)

| `dish_id` | Dish | Column | Evidence in `flavour_grammar` |
|---|---|---|---|
| `SEA-PH-026/ref` | Crispy pata | `gluten_status` | soy-vinegar-chili dip |

### v2.0.3-draft (2026-12-17, #128)

12 dietary statuses contradicted the dish's own required ingredients (found by the ingredient lexicon, #14, and
`intermediate.int_dietary_contradictions`, #16). Each was changed from `compatible` to `not_compatible`, and
`label_version` on those 12 rows was bumped from `v2.0.2-draft` to `v2.0.3-draft`. No other row or column changed.
`dishes.csv`: 1,977,754 → 1,977,802 bytes, sha256 `2dc56d68…dd8a42` → `4b4cdb2f…a3ae67c`.

| `dish_id` | Dish | Column | Evidence in `flavour_grammar` |
|---|---|---|---|
| `SEU-FR-039/ref` | Soupe au pistou | `dairy_status` | pistou with parmesan |
| `SEU-FR-040/ref` | Bourride | `gluten_status` | croutons |
| `AM-AND-014/ref` | Tallarines verdes | `treenut_status` | pesto |
| `EA-JP-029/ref` | Tonjiru | `sesame_status` | shichimi |
| `NEU-UK-039/ref` | Christmas pudding | `veg_status` | suet (`vegan_status` was already `not_compatible`) |
| `ME-TR-036/ref` | Kumpir | `veg_status` | sausage topping (`vegan_status` was already `not_compatible`) |
| `AF-NA-053/ref` | Chebakia | `vegan_status` | honey soak |
| `AF-NA-065/ref` | Makroudh | `vegan_status` | honey soak |
| `AM-BSC-057/ref` | Açaí bowl | `vegan_status` | honey |
| `EA-JP-043/ref` | Doria | `fish_status` | chicken or seafood |
| `EA-CN-014/ref` | Mala xiang guo | `fish_status` | diner-chosen meats, seafood and vegetables |
| `SEA-TH-037/ref` | Moo kratha | `fish_status` | grilled pork, seafood and meats |

The legacy `fish_status` covers fish and shellfish, and "seafood" counts as both since ingredient lexicon 1.1.0.
In every case the evidence is a required (not `optional`) grammar ingredient, so `not_compatible` was used rather
than `variant_only`; both are hidden from users with that rule.

## Licence

This catalog (`dishes.csv` and `catalog-meta.json`) is licensed under
[Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/);
see [`../LICENSE`](../LICENSE). This licence covers only the data under `data/seed/`, not the repository's code.

Suggested attribution:

> Flavor Hunter dish catalog (label version v2.0.3-draft, LLM-drafted, not human-validated),
> https://github.com/Kmegamind/flavor-hunter, licensed under CC BY 4.0.
