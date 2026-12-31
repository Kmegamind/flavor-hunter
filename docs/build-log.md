# Build log

A running record of the major steps in the Flavor Hunter rebuild, written as questions and answers so each
entry can be reused for a résumé bullet or an interview story. Newest entry at the bottom.

**Rules for entries**
- One entry per major action: a data source added, a pipeline layer finished, a model evaluated, a sprint closed,
  or a decision that changes direction.
- Numbers must come from a file in this repo (linked under *Evidence*). No "should work".
  If there is no "after" yet, say so and fill it in later.
- Short decisions go in [`decisions.md`](decisions.md); this log tells the story around them.

**Entry template**
```
## NN · YYYY-MM-DD · Title
Area: data engineering | data science | product | platform
**Q: What was the situation?**
**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
**Q: What options did we weigh, and what did we decide? Why?**
**Q: What changed? (before → after, with numbers)**
**Q: How would I describe it in one line?** (résumé bullet)
**Evidence:** links to files
```

---

## 01 · 2026-12-17 · Can an open dataset validate or replace our dish catalog?
Area: data engineering, data science

**Q: What was the situation?**
Our catalog of 2,237 dishes (1,680 mains) and its 17-dimension flavour vectors were all drafted by an LLM.
Nothing outside our own process confirmed that the dishes exist, belong to the stated country, or are mains.
We checked whether WorldCuisines `food-kb` (2,414 dishes, text from Wikipedia) could serve as an external reference
or even as the master list.

**Q: What problems did it raise?**
- *Entity resolution:* the same dish is spelled many ways ("Hot pot" / "Hotpot", "Siu mai" / "Shumai",
  accents, regional names), so a plain join on name under-counts overlap; loose fuzzy matching over-counts it.
- *Measuring the matcher:* overlap numbers mean nothing without knowing each match rule's precision and recall.
- *Schema mismatch:* WC has no course field and no flavour or dietary fields; its regions are UN geography while ours
  are cuisine groupings.
- *Licence:* the dataset card declares no licence; sibling datasets are CC BY-SA 4.0.
- *Source disagreement:* when two sources disagree (e.g. a dish's country), neither is automatically right.

**Q: What options did we weigh, and what did we decide? Why?**
- Built a tiered matcher (exact → alias → fuzzy ≥ 90 with country agreement → fuzzy for review → "contains" links)
  and hand-checked 50 random pairs per tier (250 pairs) plus 40 unmatched dishes for missed matches.
- Option A, WC as master list: rejected. Only 23% of our mains exist in WC, its extra dishes are mostly bread,
  pastry and sweets, and the licence is unclear.
- Option B, WC as a reference source: chosen. Our catalog stays the master; WC adds external IDs, aliases and
  country/course consistency flags for a human to review, never to overwrite our values.
- Wikidata (CC0, larger) is planned as the second reference source, reusing the same matcher.

**Q: What changed? (before → after)**
| | Before | After |
|---|---|---|
| Dishes confirmed by an external source | 0 | 623 (27.8%) matched; 382 of 1,680 mains (23%) |
| Known precision of the match | unknown | exact 100%, alias 78% (98% incl. variants), fuzzy-high 90%; fuzzy-review 8% → dropped |
| Recall check | none | 0 of 40 unmatched dishes had a missed same-dish match |
| Review flags for humans | 0 | 20 country disagreements, ~4 likely duplicate pairs, ~55 mains that WC files as bread/pastry/snack |
| Alias links | 0 | 71 dishes linked only through a WC alias |

**Q: How would I describe it in one line?**
Built and evaluated a tiered entity-resolution matcher between a 2.2k-dish LLM-labelled catalog and an open food
knowledge base (precision 78–100% per tier on 250 hand-checked pairs); used the results to reject the dataset as
a master source and adopt it as a reference layer that raised 20 country conflicts and duplicate candidates for review.

**Evidence:** [`research/2026-12-17-worldcuisines-overlap.md`](research/2026-12-17-worldcuisines-overlap.md),
`analysis/worldcuisines_overlap/` (`match.py`, `precision_sample.csv`, `precision_summary.csv`, `stats.json`),
`data/external/worldcuisines/SOURCE.md`.

---

## 02 · 2026-12-17 · How should external data enter the project?
Area: data engineering

**Q: What was the situation?**
Entry 01 left WC's raw files (2.7 MB) and the match outputs on disk. The repo will be public, and the
external data should become a learning exercise in proper ingestion rather than a one-off download.

**Q: What problems did it raise?**
- *Licensing and redistribution:* committing WC files to a public repo would mean redistributing text
  of unclear licence (probably CC BY-SA, which requires attribution and share-alike).
- *Reproducibility:* a CSV in git shows a result; it does not show that the result can be produced again.
- *Lineage:* anything imported must remain traceable to its source so it can be attributed or removed later.

**Q: What options did we weigh, and what did we decide? Why?**
- Commit the raw files: rejected (licence, and it hides the ingestion step).
- **Commit the code and the provenance, not the data:** chosen. Git holds the fetch script, `SOURCE.md`
  (URL, fetch date, row count, format quirks, licence notes) and the matching rules. The pipeline fetches the data
  into the database's raw layer at run time. Regenerable outputs that copy WC names or aliases are git-ignored;
  the hand-checked sample is committed because it cannot be regenerated.
- Using WC names and countries only as matching keys and review signals keeps licence risk low; WC text is not
  shown to users unless we add attribution.

**Q: What changed? (before → after)**
Before: external data and outputs sat as loose files with no version control. After: `.gitignore` keeps raw external data
out of git, each source has a `SOURCE.md`, and ingestion is scheduled as pipeline work in Sprints 1–2
(raw → staging → matching → checks). *After-numbers for the pipeline will be added when it runs.*

**Q: How would I describe it in one line?**
Designed external-data ingestion so the repo carries code and provenance, not third-party data: every source is
fetched by the pipeline, documented with licence and lineage, and reproducible from one command.

**Evidence:** `.gitignore`, `data/external/worldcuisines/SOURCE.md`, [`decisions.md`](decisions.md).

---

## 03 · 2026-12-17 · Can the catalog and both reference sources be rebuilt with one command?
Area: data engineering

**Q: What was the situation?**
The overlap checks ran as one-off analysis scripts. The matcher read our catalog from a backup folder outside the repo,
raw data had no record of when or how it was fetched, and nothing checked the catalog's values.

**Q: What problems did it raise?**
- *Reproducibility:* no single command; the catalog location was hidden in code.
- *Provenance:* no row counts or checksums for raw files, so "same data as last time?" could not be answered.
- *Validity:* 17 flavour scores and 10 dietary statuses were never checked against their allowed values; shellfish,
  egg and soy (needed for the 13 v1 rules) had no status at all.
- *Dirty external data:* WorldCuisines aliases contain placeholders and generated junk records
  (e.g. `{'name': 'John', 'age': 30, 'city': 'New York'}`); Wikidata mixes brands, video-game recipes and historic
  states ("Qing dynasty", "Korean Empire") into "dishes" and "countries".

**Q: What options did we weigh, and what did we decide? Why?**
- Load straight into Postgres vs stage to files first: staged to CSV first (no database yet; pure functions are easy
  to unit-test; phase 2 loads the same files into Postgres and dbt).
- Catalog path hard-coded vs configured: configured (CLI flag > env var > `pipeline/config.toml`); the catalog is not
  copied into the public repo, only its path and sha256 are recorded.
- Countries as free text vs codes: ISO 3166 alpha-2 everywhere; historic and sub-national names map to the modern
  country; contested or ambiguous ones stay unmapped and are counted; display names come from the ISO table plus one
  overrides file.

**Q: What changed? (before → after)**
| | Before | After |
|---|---|---|
| Commands to rebuild | several scripts, paths hard-coded | 1 (`flavor-pipeline run`), paths configured |
| Raw-file provenance | none | manifest per source: URL, fetch time, rows, sha256 (50 files) |
| Catalog values checked | 0 | 2,237 dishes × 17 dims in [0,1] + statuses vs enum → 0 rejects |
| Dietary rules per dish | 10 | 13 (shellfish/egg/soy = unknown for all 2,237 → hidden until labelled) |
| Wikidata "dishes" | 15,860 labelled items | 14,231 after dropping 1,629 non-dishes |
| Country values | 613 distinct free-text labels | ISO codes: catalog 2,230/2,237, WC 2,334/2,414 (+80 "Global"), Wikidata 8,008/14,231 |
| WC alias entries | 4,814 incl. junk | 4,499 (205 junk records dropped) |
| Tests | 0 | 153 pytest tests, ruff clean |

**Q: How would I describe it in one line?**
Built a re-runnable, tested Python ingestion layer that fetches two open datasets with checksummed manifests,
validates a 2,237-dish catalog, removes 1,629 non-dishes from 15,860 Wikidata items and maps 613 free-text country
labels to ISO codes, emitting a data-quality report on every run.

**Evidence:** `pipeline/` (README, `src/flavor_pipeline/`, `tests/`), `data/staging/dq_report.md` (git-ignored;
regenerate with `uv run --project pipeline flavor-pipeline run`).

---

## 04 · 2026-12-17 · Which of the 17 flavour dimensions carry real, distinct information?
Area: data science

**Q: What was the situation?**
All 2,237 dishes have a 17-dimension flavour/texture vector (0–1) drafted by an LLM and never checked by people.
The taste model will be built on it, so we needed to know which dimensions are informative, distinct and plausible.

**Q: What problems did it raise?**
- No reliability evidence: the only "second labelling" (50-dish pilot) is identical to the master on 14 of 17 dims,
  so it was copied, not re-labelled.
- Hidden post-processing: recalibration rule classes explain η² = 97.7% of hardness and 81.3% of salty variance,
  so those two are categories dressed as numbers.
- Confounding: meal role (dessert vs main) drives much of the correlation structure; analyses were repeated on mains only.
- Biased statistics: η² across 36 regions is inflated, so a shuffled-label chance level and a stratified bootstrap were used.

**Q: What options did we weigh, and what did we decide? Why?**
- Merge correlated dims: not supported (max |ρ| = 0.62 for umami–funky, 95% CI 0.60–0.65; no pair ≥ 0.65).
- Drop weak dims from the vector: recommended for serving_temp (region η² 0.03 = chance; it repeats meal role) and
  bitter (76% of dishes ≤ 0.1), keeping them as a category and a flag.
- Human check needed: salty, hardness, sour_ferment, fracturability, elasticity.
- The owner decides after validation; two studies were designed with acceptance thresholds fixed in advance
  (LLM self-consistency 100 dishes × 3 runs, pass at Krippendorff α ≥ 0.80; human panel 40 dishes × 3–5 raters).

**Q: What changed? (before → after)**
| | Before | After |
|---|---|---|
| Known information content | "17 dims" | 4 components clearly above chance, 6 in total (66% of variance) |
| Redundant pairs | unknown | 0 with |ρ| ≥ 0.65 |
| Dims that separate regions (mains) | unknown | warm spice η² 0.42, chili 0.37, umami 0.27 … serving_temp 0.03 (chance) |
| Label errors found | unknown | 1/618 chili dishes with heat 0; 44 sour_ferment, 35 fracturability, 20 sour_citrus contradictions with the ingredient list |
| Reliability evidence | none (pilot was a copy) | still none; both validation studies designed, samples drawn |
| Recommendation | none | 10 keep, 5 human check, 2 out of the vector, 0 merges |

**Q: How would I describe it in one line?**
Audited a 2.2k-item, 17-dimension LLM-generated feature set (Spearman, PCA with parallel analysis, factor analysis,
η² with bootstrap CIs against a permutation baseline, rule-based consistency checks); found 4–6 independent signals,
2 dimensions at chance level and 2 that were rule-determined, and pre-registered Krippendorff-α studies to validate the rest.

**Evidence:** [`research/2026-12-17-17-dim-audit.md`](research/2026-12-17-17-dim-audit.md), `analysis/dim_audit/`
(`audit.py`, `outputs/stats.json`, `outputs/eta_squared.csv`, `outputs/sanity_flags.csv`), `research/figures/17-dim-audit/`.

---

## 05 · 2026-12-17 · What from the prototype survives an iOS-native rebuild?
Area: product, design

**Q: What was the situation?**
A 1.1 MB single-file HTML prototype (with the catalog embedded) and design.md v2.1 described the app in a custom
"sticker" style. The rebuild targets an iOS-native look with every feature kept, minus the restaurant layer.

**Q: What problems did it raise?**
The prototype was too large to read as text, so its real look existed only when rendered. It and design.md disagreed
on naming and behaviour (right swipe "Like" vs "Want to try", ledger lists, heat levels, a missing "No pork" rule,
place names), and some specified features (tolerance bands, first-visit coach) were coded but never shown.

**Q: What options did we weigh, and what did we decide? Why?**
Instead of describing the prototype from memory, it was served and driven with Playwright (fixed clock, seeded random
numbers, stubbed AI runtime) so every capture is reproducible. Every screen, component and animation was classified
Keep / Simplify / Remove with a named iOS replacement. Three options for the Picks Refreshed moment go to the owner.

**Q: What changed? (before → after)**
| | Before | After |
|---|---|---|
| Reference screenshots | 0 | 52 states × light/dark at 390×844 |
| Measured design tokens | prose only | computed colours, type, radii, spacing for both themes |
| Distinct font sizes / radii in use | 20 / 16 (measured) | target: Apple text styles / 3 radii |
| Audit rows | 0 | 146 (Keep 46, Simplify 77, Remove 23); no kept feature removed |
| Prototype vs spec conflicts | unknown | 10 surfaced for the owner, 7 prototype defects |

**Q: How would I describe it in one line?**
Built a reproducible Playwright capture of a 1.1 MB prototype (52 states, light/dark, measured tokens) and turned it
into a 146-row Keep/Simplify/Remove audit that cut decorative motion and the restaurant layer while keeping every feature.

**Evidence:** `design/prototype-audit.md`, `design/prototype-tokens.json`, `design/reference/`, `design/capture_prototype.mjs`.

## 06 · 2026-12-17 · Can the staging files become a tested database with one command?
Area: data engineering

**Q: What was the situation?**
Phase 1 produced 9 clean staging CSVs (33,379 rows), but there was no database: nothing enforced types, nothing
tested relationships across sources, and the app (Supabase, Postgres 15/17) had no schema to build on.

**Q: What problems did it raise?**
Schema changes had to be reproducible migrations, not hand edits. A load had to be all-or-nothing so a partial run
never leaves mixed data. CI had no access to the catalog or the fetched external data, yet had to prove that the
migrations and models run on Postgres 15. dbt needed credentials without any secret in git.

**Q: What options did we weigh, and what did we decide? Why?**
- Migrations: Supabase CLI file naming, applied by a small `flavor-pipeline migrate` that records versions in the
  same `supabase_migrations.schema_migrations` table the CLI uses (local practice now, Supabase later, one history).
- Load: truncate + COPY of all 9 tables in one transaction with header and row-count checks, vs. per-table upserts;
  chose the simpler full refresh (the data is small and regenerated each run).
- Constraints in two layers: hard CHECKs and an enum in raw (a bad value fails the load), cross-source rules as dbt tests.
- CI: committed fixture staging CSVs built from the phase-1 raw fixtures, kept in sync by a test, loaded into a
  `pgvector/pgvector:0.8.7-pg15` container.

**Q: What changed? (before → after)**
| | Before | After |
|---|---|---|
| Database | none | local Postgres: raw (9 tables) + staging (7 dbt views) |
| Rows in Postgres | 0 | 33,379 (catalog 2,237; WorldCuisines 2,414 + 4,499 aliases; Wikidata 14,231 + 7,546 aliases + 1,629 dropped; 210 countries; 613 label mappings) |
| Migrations | 0 | 2, applied idempotently (a second run applies 0) |
| Data tests | 0 | 73 dbt tests, all passing; deliberately broken data fails 4 of them |
| Dietary statuses | 13 wide text columns | enum-typed, plus a long table (29,081 rows = 2,237 × 13); shellfish/egg/soy tested `unknown` |
| pytest | 153 | 182 (29 new, including database tests on throwaway databases) |
| CI | web only | + pipeline job: ruff, pytest, migrate, load, `dbt build` on Postgres 15.20 (35 s) |
| Commands to rebuild | several | one: `flavor-pipeline all` |

**Q: How would I describe it in one line?**
Built an idempotent Postgres layer for a 33k-row multi-source food dataset: versioned SQL migrations, a transactional
COPY loader with row-count reconciliation, and a dbt staging layer with 73 tests, verified in CI on Postgres 15.

**Evidence:** `supabase/migrations/`, `pipeline/src/flavor_pipeline/{migrate,load,dbt,database}.py`, `pipeline/dbt/`,
`.github/workflows/ci.yml` (pipeline job), PR #2 CI run.

## 07 · 2026-12-17 · Can anyone who clones the repo rebuild the catalog?
Area: data engineering

**Q: What was the situation?**
The pipeline's master input, our 2,237-dish catalog, lived in a backup folder outside the repo. A fresh clone could
not run the pipeline, and CI tested only 5 fixture dishes.

**Q: What problems did it raise?**
Reproducibility: the default path resolved to a missing file from any other checkout. Coverage: data problems in
the real catalog could only be caught on one laptop. Provenance: published data needs a licence and a clear
statement that its labels are LLM drafts, not validated values.

**Q: What options did we weigh, and what did we decide? Why?**
Keep the catalog private and configured by path, or publish it. We published it byte-identically in
`data/seed/catalog/` under CC BY 4.0 with a column dictionary and provenance notes, made it the config default
(env vars still override), and added a second CI pass on the real catalog. Byte-identical copies keep the sha256 in
earlier run reports comparable.

**Q: What changed? (before → after)**
| | Before | After |
|---|---|---|
| Catalog rows a fresh clone can stage | 0 (missing file) | 2,237 (1,680 mains, 151 countries, 0 rejects), no settings needed |
| Catalog rows loaded in CI | 5 (fixtures) | 2,237, plus `dbt build` 80/80 |
| pytest | 182 | 186 (4 real-data tests) |
| Documented catalog columns | 0 of 41 | 41 of 41 (a test fails if one is missing) |
| Local database counts after rebuild | 2,237 dishes, 29,081 dietary rows | identical (same sha256 input) |

**Q: How would I describe it in one line?**
Published a 2,237-dish dataset under CC BY 4.0 with a full data dictionary and made the pipeline and CI run on it
end to end, so any clone rebuilds the same database.

**Evidence:** `data/seed/catalog/README.md`, `pipeline/tests/test_seed_catalog.py`, `.github/workflows/ci.yml`.

## 08 · 2026-12-17 · How do we turn a custom prototype into an enforceable iOS-native design spec?
Area: product, design, platform

**Q: What was the situation?**
The prototype had a custom "sticker" look. The rebuild needs an iOS-native look with every feature kept, and many
agents will build screens in parallel.

**Q: What problems did it raise?**
Measured on the prototype: 2 web fonts, 20 font sizes, 16 corner radii, 5 hard shadows, 38 colour variables and
23 custom animations, plus two 3–5 s overlays before the payoff moments. Nothing checked tokens, so parallel agents
would drift apart.

**Q: What options did we weigh, and what did we decide? Why?**
A prose style guide vs a machine-checked spec. We wrote DESIGN.md v3 from the approved 146-row audit, defined every
token once in Tailwind v4 `@theme`, and added a checker that compares the CSS, the token map and DESIGN.md, verifies
16 brand values against the prototype, tests WCAG AA contrast in both themes and rejects hard-coded values.
Picks Refreshed is a sheet with one band animation (option A).

**Q: What changed? (before → after)**
| | Before (prototype) | After (DESIGN.md v3) |
|---|---|---|
| Web fonts | 2 | 0 (system stack) |
| Font sizes | 20 | 11 text styles |
| Corner radii | 16 | 3 |
| Shadows | 5 | 1 |
| Colour variables | 38 | 32 tokens (16 measured from the prototype) |
| Custom animations | 23 | 7 |
| Interstitial overlays | 2 | 0 |
| Token checks | none | 97 tokens, 50 contrast pairs, 0 problems; all 4 planted errors caught |

**Q: How would I describe it in one line?**
Turned a 52-state prototype into an iOS-native design system with a CI-enforced token check (97 tokens, WCAG AA
contrast in both themes), cutting font sizes from 20 to 11 and radii from 16 to 3.

**Evidence:** `docs/DESIGN.md`, `docs/design/token-map.json`, `docs/design/check_tokens.mjs`, `apps/web/src/app/tokens.css`.

## 09 · 2026-12-17 · Can one function decide dietary safety for every surface?
Area: data science, product

**Q: What was the situation?**
The app will show dishes on Today, swaps, Swipe and more. Each surface filtering on its own would let one bug show a
dish that breaks someone's dietary rule. No eligibility code existed.

**Q: What problems did it raise?**
Thirteen rules × five statuses, LLM-draft labels, custom dishes with no labels at all, and new statuses (shellfish, egg,
soy) that were still `unknown` for every dish. A filter that "mostly works" is not acceptable: the target violation
rate is 0.

**Q: What options did we weigh, and what did we decide? Why?**
One pure function, `eligible(dish, userRules)`, with no I/O, that **fails closed**: only `compatible` (or
`omit_on_request` for Vegetarian, Vegan, No pork) passes; missing, mis-cased or unrecognised values hide the dish;
custom dishes are excluded by source. It is tested against an independent oracle, not against itself.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Safety tests | 0 | 121 Vitest tests (65 rule × status cases asserted) |
| Synthetic property test | none | 2,000 dishes × 215 rule sets → 0 violations |
| Real seed catalog | none | 2,237 dishes × 93 rule sets → 0 violations |
| Mutation check | none | letting `unknown` pass fails 32 tests; an "always eligible" stub fails 98 |
| Single-rule eligible dishes (all / mains) | unknown | e.g. Vegetarian 516 / 183, Halal 1,411 / 987, Gluten 1,169 / 933; Shellfish, Eggs, Soy 0 / 0 (unlabelled) |

**Q: How would I describe it in one line?**
Built a fail-closed dietary eligibility function for 13 rules and verified it against an independent oracle on
2,000 synthetic and 2,237 real dishes with 0 violations, with mutation tests proving the suite catches regressions.

**Evidence:** PR #120, `apps/web/src/engine/eligibility/`.

## 10 · 2026-12-17 · Where do place names and taste priors come from?
Area: data engineering, data science

**Q: What was the situation?**
Places existed only as `stg_countries` (210 codes, no flag, no region, no aliases). A new user's starting taste
needs a prior per cuisine region, and every screen needs one consistent place name.

**Q: What problems did it raise?**
Small regions give unstable means; contested or ambiguous source labels must not be mapped silently; the Python
pipeline and dbt must not keep two copies of the display-name overrides.

**Q: What options did we weigh, and what did we decide? Why?**
One overrides file read by both Python and dbt (as a seed), with a test that the two agree. Priors per region ×
meal group × dimension; a region with fewer than 10 dishes borrows from its parent area, then from all dishes.
Unmapped labels are listed in the run report instead of guessed.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Places table | 210 codes, names only | `dim_place`: 210 places, 11 display overrides in use, 151 linked to a cuisine region, 25 with search aliases |
| Unmapped source labels | not visible | 37 listed in the run report (of 613 labels) |
| Taste priors | none | `region_priors`: 1,224 rows (36 regions × 2 groups × 17 dims); mains: 36 of 36 regions use their own values; snacks: 10 own, 24 borrow, 2 use all 264 |
| dbt nodes | 80 | 116, all passing |

**Q: How would I describe it in one line?**
Built a single places dimension and a hierarchical-shrinkage prior table (1,224 rows) in dbt, with one shared
overrides file and a run report that lists every unmapped source label.

**Evidence:** PR #121, `pipeline/dbt/models/marts/`, `data/seed/places/place_overrides.csv`.

## 11 · 2026-12-17 · Can ingredient lists fill the missing allergen statuses safely?
Area: data engineering, data science

**Q: What was the situation?**
Shellfish, egg and soy were `unknown` for all 2,237 dishes, so anyone with those rules saw no dishes. Nothing linked
the dietary labels to the ingredient lists, and no numbing level existed.

**Q: What problems did it raise?**
*Text-matching precision:* "oyster mushroom", "coconut milk" or "rice-flour crêpe" must not count. *Safety direction:*
ingredients can prove a dish unsafe but never safe. *Parity:* Python, SQL and TypeScript must match identically.
*Label quality:* some labels contradicted their own ingredients.

**Q: What options did we weigh, and what did we decide? Why?**
A versioned lexicon (terms, hidden forms, may-contain, exceptions) shared by every consumer; derivation fills only
`unknown`; definitions (vegan ⇒ egg-free …) apply only when the ingredient structure is fully known and clean. SQL
matching uses word n-grams (about 5 s) instead of one regex per term (over 3 min). Contradicting labels were fixed
in the catalog (#128) and now fail the build.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Lexicon | none | v1.1.0, 1,537 rows in `raw.ingredient_lexicon` |
| Lexicon hits on `compatible` labels | 52 flagged by the first draft | 43 fixed as lexicon errors, 9 real label errors found |
| shellfish_free unknown | 2,237 | 352 (252 not compatible from ingredients, 1,633 implied compatible) |
| egg_free unknown | 2,237 | 1,724 (333 not compatible, 180 implied compatible) |
| soy_free unknown | 2,237 | 1,992 (245 not compatible) |
| Label contradictions | 12 (9 label vs ingredient, 3 implied vs ingredient) | 0, and the build fails on any new one |
| Dishes with a numbing level | 0 | 21 (4 at level 1, 17 at level 2) |
| Python vs SQL parity | not checked | 0 differences over 2,237 × 13 rows |

**Q: How would I describe it in one line?**
Designed a versioned ingredient lexicon and a fail-safe SQL derivation that cut unknown shellfish statuses from 2,237
to 352 dishes, found 12 contradicting labels and turned label contradictions into a build-breaking test.

**Evidence:** PRs #122, #124, #127, #131; `data/seed/ingredient_lexicon.json`, `pipeline/dbt/models/intermediate/`,
`data/seed/catalog/README.md` (changelog).

## 12 · 2026-12-17 · Does the pipeline survive the live sources?
Area: data engineering

**Q: What was the situation?**
The fetchers had only been tested against fake responses. The first live `flavor-pipeline run --refresh` was their
first real run.

**Q: What problems did it raise?**
Large Wikidata queries were cut off mid-response; the queries had no `ORDER BY`, so file hashes changed with
unchanged content; a failed refresh dropped the old file from the manifest; one failed group stopped all staging.

**Q: What options did we weigh, and what did we decide? Why?**
Keep the adopted raw files until a fix (#129). The fix split the large queries into 10 shards each, de-duplicated
and sorted rows before writing, kept provenance on failure, and let a failed group fall back to its previous file
with a warning.

**Q: What changed? (before → after, with numbers)**
| | First live run (#19) | After the fix (#129) |
|---|---|---|
| Wall time, exit code | 47 min 30 s + 6 min 16 s resume, exit 1 | 11 min 16 s, exit 0 |
| Wikidata groups fetched | 46 of 48 | 49 of 49 (incl. native labels) |
| Truncated responses | 13 of 14 attempts at two queries | 2 of 85 requests, both recovered |
| Files whose hash changed with the same content | 37 | 0 (sorted, de-duplicated) |
| Native-name labels staged | 0 | 3,695 |

**Q: How would I describe it in one line?**
Made a Wikidata ingestion reliable under live load (exit 1 after 47 min → exit 0 in 11 min) by sharding queries,
canonicalising files so a hash change means a content change, and isolating failures with provenance.

**Evidence:** PRs #123, #140; `docs/research/2026-12-17-live-refresh-manifest-diff.md`, `pipeline/src/flavor_pipeline/fetch/`.

## 13 · 2026-12-17 · Can the overlap matchers run inside the pipeline?
Area: data engineering

**Q: What was the situation?**
The tiered matchers behind the overlap research lived in one-off analysis scripts. The app needs external IDs,
aliases and native-name candidates as pipeline data.

**Q: What problems did it raise?**
Results had to reproduce the research numbers; matches must never overwrite catalog values; uncounted tiers must
never leak into "confirmed" counts.

**Q: What options did we weigh, and what did we decide? Why?**
Port the matchers into `flavor_pipeline/match/`, store every candidate pair with its tier, and let dbt recompute and
test which tiers count (exact, alias, fuzzy_high only).

**Q: What changed? (before → after, with numbers)**
| | Analysis | Pipeline `match-v1` |
|---|---|---|
| Wikidata counted dishes | 1,274 | 1,273 |
| Counted mains (of 1,680) | 907 | 906 |
| WorldCuisines counted dishes | 623 | 621 |
| Either source | 1,382 | 1,381 |
| Candidate pairs stored | none | 4,077 |
| Real run time | n/a | about 18 s |

**Q: How would I describe it in one line?**
Moved a tiered entity-resolution matcher from research scripts into a tested pipeline step, reproducing the published
overlap within 2 dishes and storing 4,077 tiered candidate pairs for review.

**Evidence:** PR #126, `pipeline/src/flavor_pipeline/match/`, `pipeline/dbt/models/intermediate/int_dish_external_matches.sql`.

## 14 · 2026-12-17 · Is the Supabase platform safe to build on?
Area: platform

**Q: What was the situation?**
The Supabase project existed, but the app had no clients, no key handling, no secret scan and no way to test auth and
row-level security locally or in CI.

**Q: What problems did it raise?**
A server key in client JavaScript, or a swapped key, would be a silent leak. Auth and RLS can only be tested against
real Supabase services. Two migration tools (the Supabase CLI and `flavor-pipeline migrate`) must share one history.

**Q: What options did we weigh, and what did we decide? Why?**
Lazy env validation that names variables, never values; a `server-only` guard on every server module; gitleaks over
the full history plus a client-bundle grep with fake canary keys; the Supabase CLI local stack pinned in
`package.json` and started in CI. Both migration tools were checked to use the same table and columns.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Web tests | 127 | 160 (incl. 5 local-stack sign-in tests) |
| e2e tests | 1 | 2 |
| Secret scan | none | gitleaks: 29 commits, 0 leaks; planted fake keys detected |
| Migrations applied by the stack from clean | n/a | 4 of 4; `flavor-pipeline migrate` afterwards applies 0 |
| CI web job | 59 s | 1 min 26 s (the stack adds about 30 s) |

**Q: How would I describe it in one line?**
Set up secure Supabase access for a Next.js app (typed env checks, server-only guard, full-history secret scan,
canary-key bundle scan) and a local Supabase stack in CI for auth and RLS tests at a cost of about 30 s per run.

**Evidence:** PRs #125, #133; `apps/web/src/server/`, `.github/workflows/ci.yml`, `apps/web/README.md`.

## 15 · 2026-12-18 · Are the LLM's flavour labels consistent with themselves?
Area: data science

**Q: What was the situation?**
The 17-dimension audit (entry 04) found no reliability evidence for the LLM labels and pre-registered a
self-consistency study: 100 dishes × 3 runs plus a paraphrased prompt, pass at Krippendorff α ≥ 0.80.

**Q: What problems did it raise?**
The prompt that produced the catalog was lost, so a new prompt had to be written from the schema definitions. The
LLM provider changed to DeepSeek. Thresholds had to stay fixed before any result.

**Q: What options did we weigh, and what did we decide? Why?**
Analysis code and tests were committed before the first API call; interval α with a 95 % bootstrap CI (2,000 dish
resamples); a pilot of 5 dishes checked the cost before the full run.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Reliability evidence | none | α per dimension with 95 % CI, n = 100 dishes |
| Verdicts | none | 15 pass, 2 coarse only (hardness 0.731, elasticity 0.735), 0 fail |
| α range | n/a | 0.731 (hardness) to 0.975 (serving_temp) |
| Cost | n/a | 405 calls, 0 failures, about US$0.06 (US$0.119 at peak rates) |
| Drift from catalog values | unknown | 3-run mean 0.05–0.16 away (the result applies to new labels, not old ones) |

**Q: How would I describe it in one line?**
Ran a pre-registered LLM self-consistency study (405 calls, about US$0.06) with Krippendorff's α and bootstrap CIs:
15 of 17 flavour dimensions passed and 2 were restricted to coarse bins.

**Evidence:** PR #135, `docs/research/2026-12-18-llm-self-consistency.md`, `analysis/llm_consistency/`.

## 16 · 2026-12-18 · Sprint 1 closed: foundations
Area: platform, data engineering

**Q: What was the situation?**
Sprint 1 planned 13 issues: design spec, Supabase, the eligibility function and the catalog's derived data in dbt.

**Q: What problems did it raise?**
Twelve parallel issues touched the same pipeline and dbt project, and shared docs were frozen until the sprint close.

**Q: What options did we weigh, and what did we decide? Why?**
Every exit criterion was met; one fix issue (#128) was added. See [`sprints/sprint-1-retro.md`](sprints/sprint-1-retro.md).

**Q: What changed? (before → after, with numbers)**
| | Sprint start | Sprint end |
|---|---|---|
| Issues closed | 0 of 13 | 12 of 13 plus #128 (this close is the 13th) |
| pytest | 186 | 322 |
| dbt nodes passing | 80 | 194 |
| Web tests | 6 | 160 |
| Migrations | 2 | 4 |

**Q: How would I describe it in one line?**
Delivered the foundations sprint (design system, Supabase, eligibility engine, derived catalog data) with every exit
criterion met and tests up from 186 to 322 (pipeline) and from 6 to 160 (web).

**Evidence:** [`sprints/sprint-1-retro.md`](sprints/sprint-1-retro.md), PRs #9 and #120–#135.

## 17 · 2026-12-18 · Can bad catalog data be stopped before it reaches the app?
Area: data engineering

**Q: What was the situation?**
The derived models existed, but there were no marts in the shape the app reads, no gate that stops a broken catalog,
and the disagreements with external sources lived only in research tables.

**Q: What problems did it raise?**
*Gates that prove themselves:* a test that never fails proves nothing. *Lineage:* no mart column may come from an
external table, and dbt has no column-level lineage. *Signal vs noise:* warn-level problems must be visible without
blocking. *Parallel work:* two PRs that each passed CI broke `main` together (#138 + #139, fixed by #144).

**Q: What options did we weigh, and what did we decide? Why?**
Five dish marts with keys, relationships and safety invariants; six error-severity gates, each broken on purpose by
a fixture (38 broken-fixture files), so CI proves every gate fails when it should; a review queue for human
decisions; one `dq_summary` mart for warn checks, dietary coverage and row-count drift. Mains always stay course
group `main` (owner, #141).

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Mart tables | 2 (`dim_place`, `region_priors`) | 8 (+ `dim_dish`, `dish_dietary`, `dish_ingredients`, `dish_aliases`, `dish_external_refs`, `dq_summary`) |
| dbt nodes on the seed catalog | 194 passing | 396 passing, 8 warnings, 0 errors |
| Review queue | 0 items | 297 (country 73 + 31, course 73 + 93, 27 near-duplicate pairs); 20 of 20 known WorldCuisines conflicts found |
| Error gates proven by a broken fixture | 0 | 6 new gates, 38 broken fixtures |
| Mains in course group `main` | 1,660 of 1,680 | 1,680 of 1,680 |
| Unknown share of mains (visible in the report) | not reported | soy 87.8 %, egg 81.8 %, shellfish 17.9 %, halal 10.5 %, gluten 6.0 %, others ≤ 2.2 % |

**Q: How would I describe it in one line?**
Built the marts layer with six error-severity quality gates, each proven by a deliberately broken fixture, plus a
297-item human review queue and a data-quality mart that reports dietary coverage and row-count drift on every run.

**Evidence:** PRs #138, #139, #144, #145, #163, #164; `pipeline/dbt/models/marts/README.md`, `pipeline/tests/fixtures/broken/`,
`data/staging/dq_summary.md` (git-ignored; regenerate with `flavor-pipeline all`).

## 18 · 2026-12-18 · Is the eligibility rule safe for every combination of rules?
Area: data science

**Q: What was the situation?**
Entry 09 tested 215 synthetic and 93 real rule sets. AC-07-22 asks for every combination of the 13 rules
(2^13 = 8,192) on the catalog exactly as it is published.

**Q: What problems did it raise?**
The published marts differ from the raw CSV (derived statuses), so testing the CSV is not enough. A test that hides
everything would pass a "no violations" check.

**Q: What options did we weigh, and what did we decide? Why?**
An exhaustive sweep against an oracle written from the AC text, counting both violations and over-hiding, on a
synthetic edge-case catalog, the seed CSV, and the dbt marts exported by `flavor-pipeline export-catalog` in CI.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Rule sets tested | 215 synthetic, 93 real | 8,192 on each catalog |
| Checks per run | under 0.5 million | 16,801,792 (synthetic) and 18,325,504 (seed, and exported marts) |
| Violations / over-hidden | 0 / not measured | 0 / 0 |
| Eligible (dish, rule set) pairs | n/a | 354,020 on the raw CSV vs 923,768 on the published marts |
| Planted bug (omit_on_request for every rule) | n/a | 48,632 violations, test fails |

**Q: How would I describe it in one line?**
Verified a dietary filter exhaustively over all 8,192 rule combinations on the published catalog (18.3 million checks,
0 violations, 0 over-hiding), running in CI on every PR.

**Evidence:** PR #161, `apps/web/src/engine/eligibility/exhaustive.test.ts`, `pipeline/src/flavor_pipeline/export_catalog.py`.

## 19 · 2026-12-18 · How does the catalog get from the marts into the app?
Area: data engineering, platform

**Q: What was the situation?**
The marts lived in the pipeline's schemas. The app reads public tables through Supabase, which did not exist yet,
and no step copied data across.

**Q: What problems did it raise?**
A publish must never put untested data in front of users; a half-finished publish must leave the old catalog in
place; the app must not be able to write the catalog; tables and marts must not drift apart.

**Q: What options did we weigh, and what did we decide? Why?**
Eight read-only app tables that mirror the marts column for column (a pytest checks it), readable only by signed-in
users. `flavor-pipeline publish` runs only when the error gates pass, then replaces every table with `delete` +
`insert` in one transaction (not `truncate`, so the app keeps reading the old rows until commit) and compares row
counts with the marts. It also activates the seed `engine_config` in the same transaction.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| App catalog tables | 0 | 8 (7 mart copies + `engine_config`), RLS read-only, `anon` gets nothing |
| Publish | none | gated, one transaction, advisory lock; local seed run: 7 tables, 47,765 rows, counts match |
| Rollback tests | none | check violation, deferred FK failure and missing mart all leave the previous rows |
| `flavor-pipeline all` | 5 steps | adds the data-quality report and publish |

**Q: How would I describe it in one line?**
Built a gated, transactional publish from dbt marts into read-only app tables (47,765 rows), which refuses to run
unless every error-severity test passed and rolls back to the previous catalog on any failure.

**Evidence:** PRs #158, #170; `supabase/migrations/20261218140000_app_catalog_tables.sql`, `pipeline/src/flavor_pipeline/publish.py`.

## 20 · 2026-12-18 · Can users sign in, and is every user's data isolated?
Area: platform, product

**Q: What was the situation?**
No user table, no sign-in, no event log and no AI path existed.

**Q: What problems did it raise?**
Every user table must be protected by row-level security, and a new table must not be able to skip it. Analytics
events and AI prompts must carry nothing personal. AI output must be validated and must never leak a key or prompt.

**Q: What options did we weigh, and what did we decide? Why?**
Five user-table conventions with tests that discover user tables from the database catalog, so a new table without
RLS fails CI; two-user isolation tests on every table; `logEvent` and `runAiCall` as the only paths for events and AI
calls, both refusing personal data; sign-in with Google and an email link, with a database trigger creating the
profile row.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| User tables with RLS and isolation tests | 0 | 11 (plus the `stamps` view) |
| DB tests on the local stack | 0 | 147 |
| Migrations | 4 | 12 |
| e2e tests | 2 | 13 (sign-in, email link, shell, badge) |
| AI calls | no path | `runAiCall`: session check, privacy checks, per-kind timeouts (8–30 s), JSON Schema validation, one `ai_calls` row per call |

**Q: How would I describe it in one line?**
Built Supabase auth (Google and email link) and 11 RLS-protected user tables with self-discovering coverage tests
and two-user isolation tests, plus privacy-checked event logging and a validated, logged server-only LLM call path.

**Evidence:** PRs #137, #143, #146, #147, #156, #159, #162; `apps/web/tests/db/`, `supabase/migrations/`.

## 21 · 2026-12-18 · Which flavour dimensions may rank dishes?
Area: data science

**Q: What was the situation?**
The taste profile engine (PR #136) tracked all 17 dimensions but gave none of them ranking weight, because none had
passed validation. The self-consistency study (entry 15) then passed 15 and limited 2 to coarse bins.

**Q: What problems did it raise?**
Weights must follow the pre-registered rule, not taste. Coarse-only dimensions must not separate two dishes in the
same bin. A heat change in My rules must not be fought by old "too spicy" signals.

**Q: What options did we weigh, and what did we decide? Why?**
Owner decision: the 13 passing dimensions rank at weight 1; hardness and elasticity rank only through 3 coarse bins;
serving_temp and bitter stay off. Weights live in `engine_config`, never in code, and the parser refuses a config
that breaks the rule. Earlier chili-heat signals are skipped after a heat change.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Dimensions with ranking weight | 0 | 15 (13 fine + 2 in coarse bins) |
| Engine version | `profile-heuristic-0.1.0+weights-none` | `profile-heuristic-0.3.0+weights-llm13-coarse2-provisional` |
| Profile tests | 49 | 90 (plus 200 synthetic users with valid bands) |
| Weight on serving_temp or bitter | not guarded | refused by `parseEngineConfig` |

**Q: How would I describe it in one line?**
Turned a validation study into ranking configuration: 15 of 17 LLM-labelled dimensions carry weight (2 only in coarse
bins), enforced by a config parser that refuses any weight the pre-registered rule does not allow.

**Evidence:** PRs #136, #149, #153; `apps/web/src/engine/profile/`, `data/seed/engine_config.json`.

## 22 · 2026-12-18 · How will we know whether the taste model works?
Area: data science

**Q: What was the situation?**
The plan compares the full model with a region-only and a popular baseline, but no rating had been collected yet.
Choosing the metric or the stopping rule after seeing data would make any result untrustworthy.

**Q: What problems did it raise?**
Small sample (at most 30 raters), two comparisons at once, optional stopping, and the risk of reading "inconclusive"
as "no effect".

**Q: What options did we weigh, and what did we decide? Why?**
Pre-registered before any data: NDCG@6 per user, people split 1 development + 2 evaluation, paired bootstrap
(10,000 resamples, fixed seeds), Holm across the 2 comparisons, MUI 0.05, one look after a fixed 4-week window.
The owner decided that launch is not gated on the result and that fewer than 8 analysable users means no verdict.

**Q: What changed? (before → after, with numbers)**
Before: no written evaluation rule. After: every outcome (useful, harm, equivalent, inconclusive) has a fixed action,
written before any rating exists. Planning simulation (not results): with about 20 evaluation users the CI
half-width is ±0.04 to ±0.09, so a true +0.10 is usually detected (69–99 %) and a true +0.05 is usually inconclusive.

**Q: How would I describe it in one line?**
Pre-registered a recommender evaluation (NDCG@6, paired bootstrap, Holm correction, fixed window) with a decision for
every outcome, before collecting any data.

**Evidence:** PR #142, `docs/research/model-evaluation-plan.md`.

## 23 · 2026-12-18 · Sprint 2 closed: catalog in the database, accounts, UI kit
Area: platform, data engineering

**Q: What was the situation?**
Sprint 2 planned 20 issues; up to 11 agents worked in parallel, each with its own PR.

**Q: What problems did it raise?**
`main` broke twice although every PR was green on its own (#138 + #139; #147 merged before a rebase). A wave of 11 PRs
needed 11 sequential merges, each followed by an update and a CI re-run. Migration versions could collide, shared
append-only files conflicted every wave, only one local Supabase stack could run at a time, and many agents shared one
GitHub API rate limit.

**Q: What options did we weigh, and what did we decide? Why?**
Merge rules and a `needs-rebase` label workflow (no bot rebases), a rebase skill that resolves only pure insertions in
append-only files, a CI check for unique migration versions, and from the next wave one wave PR per batch of
parallel issues. See [`sprints/sprint-2-retro.md`](sprints/sprint-2-retro.md).

**Q: What changed? (before → after, with numbers)**
| | Sprint start | Sprint end |
|---|---|---|
| Planned issues closed | 0 of 20 | 16 of 20 in the sprint; #28, #29 and #35 during Sprint 3's first waves; this close is the 20th |
| Follow-up issues opened and closed | — | 10 (#129, #141, #148, #150, #151, #152, #154, #165, #166, #168) |
| pytest | 322 | 391 in CI (PR #164) |
| dbt nodes passing on the seed catalog | 194 | 396 (8 warnings) |
| Migrations | 4 | 12 |
| PRs to merge one wave | 11 | 1 (wave PRs from Sprint 3) |

**Q: How would I describe it in one line?**
Shipped the catalog-to-database and accounts sprint and, after parallel PRs broke `main` twice, introduced merge
rules, a rebase workflow and single wave PRs that cut 11 merges per wave to 1.

**Evidence:** [`sprints/sprint-2-retro.md`](sprints/sprint-2-retro.md), [`process/merging.md`](process/merging.md).

## 24 · 2026-12-18 · Do the rankers ever show a dish they should not?
Area: data science, product

**Q: What was the situation?**
Today (3 Cook at home + 3 Eat out picks, swaps) and Swipe (10-card batches) needed rankers, and every surface had to
get its dishes from one shared, safe path.

**Q: What problems did it raise?**
A ranker that calls the eligibility check correctly today can lose it in a refactor; a bug inside `eligible()` itself
would pass any test that uses `eligible()` as its oracle; course rules, hunger levels, no-repeats and the Taste of home
guarantee all interact.

**Q: What options did we weigh, and what did we decide? Why?**
Pure, seeded rankers that call `eligible()` themselves, one server entry point (`getEligibleDishes`) guarded by an
import-boundary test, and a synthetic-user safety suite whose oracle is written from the AC text, not from
`eligible()`. Mutation checks prove each guard: the suite must turn red when a safety step is removed.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Rankers | none | `rankToday`, swaps (7 chips), context tags, `buildBatch` / `applyBatch` |
| Synthetic-user safety suite | none | 34 users × every hunger level, 3 seeds, every swap, 4 Swipe batches, on 3 catalogs (801 synthetic, 2,237 seed, exported marts): 0 violations |
| Deliberate breaks caught | n/a | 8 of 8 (7 to 2,185 violations each) |
| Web unit tests | 973 (wave s3-1) | 1,315 |
| Catalog snapshot load | n/a | 2,500 dishes × 13 rules in about 160 ms, cached per engine version |

**Q: How would I describe it in one line?**
Built seeded recommendation rankers behind a single eligibility entry point and a 34-persona synthetic safety suite
with an independent oracle, which caught all 8 deliberately injected safety bugs.

**Evidence:** PRs #169, #172, #174, #178; `apps/web/src/engine/today/`, `apps/web/src/engine/swipe/`,
`apps/web/src/engine/safety/`, `apps/web/src/server/eligibility/`.

## 25 · 2026-12-18 · Can a new user get through onboarding?
Area: product

**Q: What was the situation?**
Sign-in worked, but a new user landed on an empty onboarding page. The PRD defines four steps: home, top 3 dishes,
rules and skips, heat and numbing.

**Q: What problems did it raise?**
Answers must survive a reload or a second device; a lookup for an unknown dish must not block adding others; place
names must come only from the places table; the rule step must say honestly which rules hide most of the menu.

**Q: What options did we weigh, and what did we decide? Why?**
A flow shell that saves each step on the server and resumes on any device; step bodies built in parallel in their own
feature folders; place search through the places endpoint with a boundary test that forbids building place names in
code; a coverage footnote computed from the catalog's `unknown` shares.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Onboarding steps built | 0 of 4 | 4 of 4 (finish and reveal come with #62) |
| e2e tests (local stack) | 13 | 31, incl. axe scans on every step |
| DB tests (local stack) | 147 | 264 |
| Screenshots in `docs/design/app/` | shell only | every onboarding state, light and dark |

**Q: How would I describe it in one line?**
Shipped a resumable four-step onboarding flow (server-saved per step, axe-checked in light and dark) built by four
agents in parallel and assembled in one wave PR.

**Evidence:** PRs #174, #178; `apps/web/src/features/onboarding/`, `apps/web/e2e/onboarding-*.spec.ts`.

## 26 · 2026-12-18 · Is the pipeline reproducible and visible as a graph?
Area: data engineering

**Q: What was the situation?**
`flavor-pipeline all` rebuilt the catalog, but nothing proved that two runs give the same outputs, and the pipeline's
steps could only be read in code.

**Q: What problems did it raise?**
Row order, float printing, time zones and Python hash seeds can all change output bytes; the run had no record of its
inputs; an orchestrator must not become a second, drifting code path.

**Q: What options did we weigh, and what did we decide? Why?**
Export every mart sorted in `C` collation with pinned print settings, and write a run report with every input and
output hash plus one fingerprint. Dagster wraps the same functions as assets (dbt models and tests included); CI and
the scheduled run keep using `flavor-pipeline all`.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Proof of reproducibility | none | two fresh databases: same fingerprint, all 8 mart CSVs byte-identical (`dim_dish` 2,237 rows, `dish_dietary` 29,081); staging identical under two `PYTHONHASHSEED` values |
| Run record | DQ report only | `run_report.json` / `.md`: catalog sha256, source manifests, every staging and mart hash, dbt exit code, publish counts |
| Orchestration | none | Dagster: 47 assets materialised with the same fingerprint and publish counts as `all`; 50 nodes in `dagster dev` |
| pytest | 481 | 602 |

**Q: How would I describe it in one line?**
Made a dbt pipeline byte-for-byte reproducible with a fingerprinted run report and exposed it as a 47-asset Dagster
graph that produces the identical fingerprint.

**Evidence:** PRs #174, #178; `pipeline/src/flavor_pipeline/report.py`, `pipeline/dagster_defs/`, `pipeline/README.md`.

## 27 · 2026-12-18 · Can people find a dish by its name in their own language?
Area: data engineering, product

**Q: What was the situation?**
The catalog held only English names. A user typing a dish name in its original script found nothing and fell back to
the paid, slower AI lookup. The owner decided that native names are catalog data (decision 2026-12-18).

**Q: What problems did it raise?**
Wikidata labels carry language tags that do not always match their script; one script has simplified and traditional
forms and several romanisations; the best libraries for two romanisations are GPL; LLM-drafted names need a human gate.

**Q: What options did we weigh, and what did we decide? Why?**
Collect native names in the pipeline (Wikidata labels and alt labels in the dish's languages; a one-time LLM draft only
behind a 100-row spot check), check that each name's script matches its BCP 47 tag, generate script variants with
permissive libraries or small in-house tables, and publish one `dish_search_names` table that search matches as a
confident alias.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Dishes findable by a native name | 0 | 645 of 2,237 (28.8 %), coverage by region from 74 % to 0 % (marts README) |
| Search names | English names and aliases only | `dish_search_names`: 6,813 rows (native names, variants, romanisations) |
| Native-name candidates staged from Wikidata | 0 | 3,695 labels (entry 12), plus alt labels |
| dbt nodes passing | 396 | 409 (local seed run) |

**Q: How would I describe it in one line?**
Added multilingual dish search (6,813 search names, 645 dishes findable by native name) with script-checked names,
generated script variants and a human gate on LLM drafts, without adding any GPL dependency.

**Evidence:** PRs #177, #178; `pipeline/src/flavor_pipeline/` (`scripts.py`, `variants.py`, `native_draft.py`),
`pipeline/dbt/models/marts/README.md`, `apps/web/src/server/search/`.

## 28 · 2026-12-18 · Who decides how a place is named?
Area: product, data engineering

**Q: What was the situation?**
Some place display names and flags were stated in docs, comments and tests, and one analysis grouped places before
comparing them. The repo is public.

**Q: What problems did it raise?**
Rules about particular places spread across code and docs drift apart and are hard to review; every surface must show
the same name and mark.

**Q: What options did we weigh, and what did we decide? Why?**
Owner decision: place names and flags are data only. The places data file holds display names, search aliases and a
`flag` column (empty or `none`); the app shows whatever the places table holds; tests use made-up places; the overlap
analyses compare places as each source names them; the map from source country labels to ISO codes moved from code
into `data/seed/places/place_labels.csv` (#182).

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Place rules stated in code, docs or tests | several | 0 (values live in `data/seed/places/place_overrides.csv`) |
| Source-label mappings held in code | 199 | 0 (same entries in `place_labels.csv`; staging byte-identical) |
| Places without a flag | 0 (column required) | 1 of 210, as the data file says (migration `20261219160000`) |
| Overlap analysis, strong pairs in the same country | 585 | 582 (13 now in the same UN sub-region); hand-checked precision unchanged |

**Q: How would I describe it in one line?**
Moved every place-naming choice out of code and docs into one versioned data file, so the app shows one consistent
name and mark per place and code review never has to judge them.

**Evidence:** PRs #179, #180, #182; `data/seed/places/place_overrides.csv`, `place_labels.csv`, [`decisions.md`](decisions.md).

## 29 · 2026-12-18 · Is the catalog live?
Area: data engineering, platform

**Q: What was the situation?**
Everything had run on local databases. The owner approved loading the catalog into the live Supabase project (#29).
The first live load closed #29 earlier on 2026-12-18 (its numbers are not recorded in the repo); a second run then had
to bring the live database up to the native names (#175) and the place-data change (#179).

**Q: What problems did it raise?**
The live database is an upgrade, not a fresh build. The second run applied the two new migrations and loaded the raw
tables, then stopped at `dbt seed` (`column "flag" of relation "place_overrides" does not exist`): dbt's default seed
run reuses the existing table, and the seed file had gained a column. CI never saw it because it starts empty. The run
stopped before publish, so the app tables were untouched.

**Q: What options did we weigh, and what did we decide? Why?**
Rebuild seed tables on every run (`+full_refresh: true`; they are tiny), with a test that starts from the old table
shape and an upgrade simulation from the code before #179 (PR #181). Then repeat the approved run.

**Q: What changed? (before → after, with numbers)**
| | Before the run | After the run |
|---|---|---|
| Migrations on the live project | 12 | 14 |
| dbt build | stopped at `dbt seed` | PASS=408, ERROR=0, WARN=9 (`row_count_drift` on `dish_aliases` 2,636 → 3,217, +22 %, expected from native names) |
| Published | — | 8 tables, 55,159 rows |
| Places | — | 210 (1 without a flag) |
| Search names | none live | `dish_search_names` 6,813 rows; 645 dishes findable by a native name |
| RLS | — | on for 26 of 26 public tables |
| Users | — | 0 |

**Q: How would I describe it in one line?**
Published a gated 55,159-row catalog to production Postgres (RLS on 26 of 26 tables), after turning a failed upgrade
run into a regression test for seed-schema changes.

**Evidence:** PR #181, `pipeline/tests/test_dbt_seeds.py`, `pipeline/dbt/dbt_project.yml`.

## 30 · 2026-12-18 · Sprint 3 closed: rankers and onboarding
Area: platform, data science, product

**Q: What was the situation?**
Sprint 3 planned 18 issues: rankers, the eligibility entry point, onboarding steps 1–4, and a reproducible pipeline
under Dagster. It was the first sprint built with wave PRs.

**Q: What problems did it raise?**
Wave branches still needed a coordinator to resolve one semantic conflict (place marks) and a flaky axe scan; the
live upgrade found a seed-schema bug CI could not see; the weekly-workflow exit criterion belonged to a Sprint 4 issue.

**Q: What options did we weigh, and what did we decide? Why?**
See [`sprints/sprint-3-retro.md`](sprints/sprint-3-retro.md).

**Q: What changed? (before → after, with numbers)**
| | Sprint start | Sprint end |
|---|---|---|
| Planned issues closed | 0 of 18 | 17 of 18 (this close is the 18th), plus 4 added issues |
| PRs merged for those issues | — | 3 wave PRs + 1 own PR (instead of about 20) |
| Web unit tests | 698 (PR #157) | 1,315 |
| DB tests | 147 | 264 |
| e2e tests | 13 | 31 |
| pytest | 391 | 602 |
| dbt nodes passing (local seed) | 396 | 409 |
| Migrations | 12 | 14 |

**Q: How would I describe it in one line?**
Delivered recommendation rankers, a safety-tested eligibility entry point, four onboarding steps and a reproducible
Dagster pipeline in 3 wave PRs, and published the catalog live.

**Evidence:** [`sprints/sprint-3-retro.md`](sprints/sprint-3-retro.md), PRs #169, #172, #174, #178–#181.

## 31 · 2026-12-19 · Can the catalog refresh itself every week without touching the live schema?
Area: data engineering, platform

**Q: What was the situation?**
`flavor-pipeline all` rebuilt and published the catalog, but only when someone ran it by hand, and CI ran `dbt build`
without checking that every layer actually ran.

**Q: What problems did it raise?**
A scheduled job that writes to production must never overlap with itself, never run on forks, never print the
connection secret, and skip cleanly when the secret is absent. The repository secret `DATABASE_URL` already existed, so
the first scheduled run after merge would also have applied any pending migration from `main` to the live database:
merging a PR would quietly change the live schema.

**Q: What options did we weigh, and what did we decide? Why?**
A GitHub Actions workflow (Monday 05:17 UTC plus manual trigger, one run at a time, never cancelled midway, reports
uploaded as an artifact). The owner chose "data refresh only": the weekly run uses `flavor-pipeline all --no-migrate`,
which checks read-only that every migration is applied and, if any is pending, lists them, writes nothing and exits 1.
Migrations reach live only through an owner-approved manual run. In CI, a step fails unless every staging,
intermediate and marts model ran and succeeded.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Scheduled catalog refresh | none | weekly workflow, `all --no-migrate` |
| CI check that every dbt layer ran | none | 8 staging / 11 intermediate / 9 marts models must succeed |
| Seed-catalog `dbt build` | PASS=409 | PASS=412, ERROR=0 |
| Workflow tests | 0 | 8 (`pipeline/tests/test_workflows.py`, written first); 17 after PR #189 |

**Q: How would I describe it in one line?**
Scheduled a weekly production data refresh in GitHub Actions that refuses to run against a database with pending
schema migrations, separating data refreshes from owner-approved schema changes.

**Evidence:** PR #184 (#61); `.github/workflows/pipeline-weekly.yml`, `pipeline/src/flavor_pipeline/cli.py`,
`pipeline/tests/test_workflows.py`.

## 32 · 2026-12-19 · Can AI calls be capped and cached per user?
Area: platform

**Q: What was the situation?**
Every AI feature calls DeepSeek through one module (`runAiCall`), but nothing limited how often one user could call it,
and repeating a lookup paid for the same answer again.

**Q: What problems did it raise?**
Limits must be checked before the paid call and must fail closed when the count cannot be read; a cache shared by all
users must hold nothing personal; per-user answers (reasons, recipes) must follow the user-table rules.

**Q: What options did we weigh, and what did we decide? Why?**
Per-user limits over a rolling 24 h window plus a per-minute cap; a cache keyed by sha-256, read before the limit, so a
hit costs nothing and is logged `cached=true`. The shared `ai_cache` is server-only (`fh:server_only`: RLS on, no
policies); `ai_user_cache` is a normal user table.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Per-user limits | none | 60 reason batches, 20 recipes, 10 lookups per rolling 24 h; 10 calls per minute |
| Repeated identical request | a new paid call | a cache hit, no SDK call |
| Server-only tables guarded by a test | 0 | `ai_cache` (`server-only-tables.test.ts`) |

Still open: users can delete their own `ai_calls` rows, which resets their count (see `known-issues.md`).

**Q: How would I describe it in one line?**
Added fail-closed per-user rate limits and a content-addressed response cache in front of a paid LLM API.

**Evidence:** PR #184 (#76); `apps/web/src/server/ai/`, `supabase/migrations/20261219170000_ai_cache.sql`.

## 33 · 2026-12-19 · Does the core loop work end to end?
Area: product

**Q: What was the situation?**
The rankers, the eligibility entry point and onboarding existed, but no screen showed a recommendation: there was no
Today picks API, no dish card, no Swipe screen and no way to log a meal.

**Q: What problems did it raise?**
Fourteen issues (#62–#75) touched the same few screens; every dish shown had to come from `getEligibleDishes` and carry its
diet tags and safety notes; a meal must never be counted twice (Swipe's "I'm eating this now" vs Eat this); a 10-card
Swipe batch must apply all or nothing.

**Q: What options did we weigh, and what did we decide? Why?**
One server module per stored thing (`server/today/` for picks, `server/swipe/` for batches, `server/passport/` as the
only writer of meal logs, guarded by a boundary test); the batch applies through one security-invoker database
function, so RLS still holds; Eat this writes the meal log and no signal, Swipe's eat action writes one signal and no
meal log. Built in three waves, with the coordinator wiring diet tags into the Today and Swipe cards and aligning the
three "nothing fits your rules" states before each wave PR.

**Q: What changed? (before → after, with numbers)**
| | Sprint 3 end | Sprint 4 end |
|---|---|---|
| Screens a user can use after onboarding | an empty Today shell | Today (picks, toggle, Eat this, card menu, states) and Swipe (stack, progress, Undo, states) |
| Web unit tests | 1,315 | 1,839 (PR #188) |
| DB tests (local stack) | 264 | 330 (largest count recorded on a Sprint 4 branch) |
| e2e tests | 31 | 65 (full runs on the #67 and #74 branches) |

**Q: How would I describe it in one line?**
Shipped the end-to-end recommendation loop (picks API, dish cards, swipe stack with atomic batch apply, meal logging
with Undo) in three wave PRs, with dietary safety tested on every surface.

**Evidence:** PRs #184, #187, #188; `apps/web/src/server/today/`, `apps/web/src/server/swipe/`,
`apps/web/src/server/passport/`, `apps/web/src/features/`.

## 34 · 2026-12-19 · Does a new dietary rule apply to dishes already shown?
Area: data science, product

**Q: What was the situation?**
Today picks and Swipe batches are stored, so a reload shows the same dishes. A rule added after they were stored
would not reach them: a user who adds Peanuts could still see a peanut dish in the open batch.

**Q: What problems did it raise?**
Every read path must re-check, not only the build path; a dropped pick must be refilled without breaking the 3 + 3
layout or the Taste of home guarantee; a batch with fewer cards must still finish.

**Q: What options did we weigh, and what did we decide? Why?**
Re-check on every read through `getEligibleDishes` (no change to the eligibility core): the Today store needs the
re-check as an argument, so picks cannot be read unchecked; unswiped cards that broke a rule are removed and a batch
emptied before any swipe is rebuilt. Kept as its own PR, reviewed apart from the waves, because it is safety code.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Stored picks and cards re-checked on read | no | yes, on every read |
| Tests | 0 | 14 unit (11 fail with the drops turned off) + 4 DB tests |
| Today after a pick is dropped | n/a | still 3 + 3, home dish first when the home pick was dropped |

**Q: How would I describe it in one line?**
Closed a stale-data safety gap by re-validating stored recommendations against current dietary rules on every read,
proven by mutation testing.

**Evidence:** PR #186 (#75); `apps/web/src/server/eligibility/recheck.ts`, `apps/web/tests/db/recheck.test.ts`.

## 35 · 2026-12-19 · Is the rating study ready, and who rates first?
Area: data science

**Q: What was the situation?**
The evaluation plan compares the taste model with a simpler ranker on ratings from 20–30 people (AC-11-21). The study
needed its own data, consent and withdraw flow, separate from app accounts.

**Q: What problems did it raise?**
Raters have no app account, so study rows cannot use the user-table rules; nothing may be stored before consent;
withdraw must delete everything; the 30 rated dishes must still respect the rater's dietary rules.

**Q: What options did we weigh, and what did we decide? Why?**
A new table class `fh:study` (RLS on, no client policies, service role only, no `user_id`, every row cascades from the
participant), a consent screen that stores nothing before "I agree", and a sample of 10 home, 10 widely known and 10
random main dishes drawn through `getEligibleDishes(studyId, "study")`. The owner then decided to rate alone first
(owner pilot): with one rater the results are descriptive only, with no confidence interval and no verdict.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Study tables | 0 | 5 (`study_participants`, `study_ratings`, `study_annotations`, `study_events`, `study_profiles`) |
| Study flow | none | consent → onboarding answers → 30-dish rating with resume → withdraw |
| Raters | 0 | 0 (owner pilot next; the study migrations are not live yet) |

**Q: How would I describe it in one line?**
Built a consent-first human rating study with a separate, server-only data class and full withdrawal, then staged it
as an owner pilot before recruiting.

**Evidence:** PRs #184 (#77), #187 (#78), #191; `docs/research/model-evaluation-plan.md` §6.

## 36 · 2026-12-19 · Sprint 4 closed: Today and Swipe
Area: platform, product, data science

**Q: What was the situation?**
Sprint 4 planned 20 issues: the Today and Swipe screens with their APIs, Eat this and the Passport server, AI limits,
the weekly pipeline and the rating study.

**Q: What problems did it raise?**
Seven parallel agents in the first wave hit both the GitHub API limit and the usage limit; safety elements built in
one issue were not shown by the screens built in another; issue-branch pushes hit Vercel's daily deployment limit; the
five new migrations are not on the live database.

**Q: What options did we weigh, and what did we decide? Why?**
See [`sprints/sprint-4-retro.md`](sprints/sprint-4-retro.md).

**Q: What changed? (before → after, with numbers)**
| | Sprint start | Sprint end |
|---|---|---|
| Planned issues closed | 0 of 20 | 18 of 20 (#79 is an owner pilot; this close is the 20th) |
| PRs merged | — | 3 wave PRs + 1 own PR + 3 owner-decision PRs |
| Web unit tests | 1,315 | 1,839 |
| DB tests | 264 | 330 |
| e2e tests | 31 | 65 |
| pytest (collected) | 602 | 620 |
| dbt nodes passing (local seed) | 409 | 412 |
| Migrations in the repo | 14 | 19 (5 not yet applied to live) |

**Q: How would I describe it in one line?**
Delivered the end-to-end Today and Swipe loop, per-user AI limits, a weekly data refresh and a consent-first rating
study in 3 wave PRs, with dietary safety re-checked on every read.

**Evidence:** [`sprints/sprint-4-retro.md`](sprints/sprint-4-retro.md), PRs #184–#189, #191.

## 37 · 2026-12-20 · Does the app learn from what the user does, and show it?
Area: product

**Q: What was the situation?**
After Sprint 4 a user could get picks, swipe and log meals, but nothing showed what the app had learned, a meal could
not be rated, and every card's reason was empty.

**Q: What problems did it raise?**
Feedback must change the profile and still be undone exactly (PRD rule 4) without touching meal logs or stamps; AI
reasons must never use banned terms or invent facts; every dish on My Taste (Want to try stamps) must still pass the
user's rules; six issues filled slots on the same My Taste page.

**Q: What options did we weigh, and what did we decide? Why?**
The owner dropped the automatic "How was it?" pop-up: feedback lives in Recently eaten on My Taste, and It was fine
gets "Noted." with Undo. Each feedback row stores the ids of the signals it wrote (`feedback.signal_ids`), so Undo
reverts exactly those. Reasons start from a template at once; one batched AI call per Today screen replaces them only
when they pass the checks (banned terms, 2–3 sentences, at most 45 words, food first, the history link named). My
Taste was built as one page with named slots, one issue per slot.

**Q: What changed? (before → after, with numbers)**
| | Sprint 4 end | Sprint 5 end |
|---|---|---|
| My Taste | an empty tab | identity card and share, 6 comfort-zone bands, My rules, 3 lists, Food passport with Recently eaten, Settings |
| Answers to "How was it?" | 0 | 3 (Loved, It was fine, Not for me with reason chips), each with one-tap Undo |
| Today card reason | none | template at once, AI reason when it passes the checks, Report this reason |
| e2e tests | 65 | 125 (largest on a Sprint 5 branch, #82) |

**Q: How would I describe it in one line?**
Closed the learning loop: feedback, swipes and swaps update a visible taste profile, with exact one-tap Undo and
validated AI explanations.

**Evidence:** PRs #190, #198, #202; `apps/web/src/features/my-taste/`, `apps/web/src/server/feedback/`,
`apps/web/src/server/ai/`.

## 38 · 2026-12-19 · Can a retried tap log a meal twice?
Area: platform

**Q: What was the situation?**
Eat this writes a meal log and a stamp. On a slow network a user can tap "Try again" while the first request has in
fact succeeded.

**Q: What problems did it raise?**
Two writes for one meal would double the Passport (PRD rule 5) and the metrics; deduplicating by dish and time would
also merge two real meals.

**Q: What options did we weigh, and what did we decide? Why?**
An idempotency key: the client makes a random UUID per tap and keeps it for "Try again"; a unique index on
`(user_id, idempotency_key)` makes the database the referee, and a repeat answers with the first result. The
migration went live before the merge, because the new client always sends a key.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Two concurrent requests with the same key | 2 meal logs possible | 1 meal log, 1 stamp, 1 `stamp_created` event (5 runs in a row) |
| Tests for it | 0 | 4 server, 2 client, 2 DB |

**Q: How would I describe it in one line?**
Made meal logging idempotent with client-generated keys and a partial unique index, proven by concurrent DB tests.

**Evidence:** PR #194 (#193); `supabase/migrations/20261219220000_meal_logs_idempotency_key.sql`.

## 39 · 2026-12-19 · Can an AI-written recipe break a dietary rule?
Area: data science

**Q: What was the situation?**
Recipes come from an LLM (Sprint 6). Eligibility guarantees that the dish fits the user's rules; nothing yet checked
the ingredients the model writes.

**Q: What problems did it raise?**
A recipe can name an allergen in a hidden form; ingredients may be written in another script; a check that passes on
text it cannot read would be unsafe.

**Q: What options did we weigh, and what did we decide? Why?**
A pure function over the same ingredient lexicon the catalog uses (terms, hidden forms, skip terms; a `may_contain`
term gives "Check the label"), failing closed on anything it cannot read. Kept as its own PR for owner review.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| AC-07-24 fixture violations flagged | — | 5 of 5 (100 %) |
| Tests | 0 | 1,229 (every term and hidden form of all 13 rules) |
| Removed checks caught by a failing test | — | 10 of 10 |

**Q: How would I describe it in one line?**
Built a fail-closed recipe safety checker on the shared allergen lexicon, mutation-tested across all 13 dietary rules.

**Evidence:** PR #197 (#93); `apps/web/src/engine/recipe-check/`.

## 40 · 2026-12-20 · Can an LLM fill the missing allergen labels without making them unsafe?
Area: data engineering, data science

**Q: What was the situation?**
For soy and egg, 87.8 % and 81.8 % of mains are `unknown`, so users with those rules see few dishes (`dq_summary`,
PR #163).

**Q: What problems did it raise?**
An LLM label that says "compatible" for a dish that has the allergen is a safety failure; a spot check of 100 rows
with no error does not prove a zero error rate.

**Q: What options did we weigh, and what did we decide? Why?**
A one-time labelling step whose output passes a per-rule gate: `compatible` loads only after a complete 100-row spot
check with zero `wrong`; `not_compatible` always loads (it only hides); an LLM `compatible` that hits the rule's
lexicon becomes `unknown`; labels only fill statuses that are still `unknown`. The report states the 95 % upper bound
(0 of 100 → 3.0 %), not "zero".

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Path from LLM label to the app | none | draft → spot-check sheets → gate → `raw.dietary_llm_labels` → dbt → publish |
| Gate checks with a failing test when removed | — | 11 of 11 |
| dbt build (offline, throwaway Postgres) | — | PASS=422, WARN=8, ERROR=0 |
| Live LLM labels | 0 | 0 (the owner's draft run, about 200 calls for 4,022 dish-rule pairs, and the spot checks are pending) |

**Q: How would I describe it in one line?**
Designed a human-gated LLM labelling pipeline for allergens in which a model label can only hide dishes until a spot
check passes, with the residual error stated as a confidence bound.

**Evidence:** PR #200 (#96); `pipeline/src/flavor_pipeline/label/dietary.py`,
`supabase/migrations/20261220010000_dietary_llm_labels.sql`.

## 41 · 2026-12-20 · Is the evaluation ready before any rating exists?
Area: data science

**Q: What was the situation?**
The evaluation plan was frozen before any data (entry 22). The owner pilot (entry 35) means the first data set may
have one rater.

**Q: What problems did it raise?**
The harness had to implement the plan exactly (metrics, split, seeds, multiple-comparison correction) and refuse a
verdict the data cannot support; every ranker had to be scored on the same safe dish set.

**Q: What options did we weigh, and what did we decide? Why?**
`analysis/model_eval/`: tie-aware NDCG@6, hit rate@3, paired bootstrap (10,000 resamples) with Holm and a Wilcoxon
cross-check; fewer than 8 evaluation users gives "descriptive pilot, no verdict". `npm run eval:score` scores a study
export with three rankers (full, region-only, leave-one-user-out popular) after one shared eligibility check.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Analysis tests | 35 | 70 |
| NDCG checked against the plan's hand-computed values | — | 0.764, 0.817, 0.568 |
| Synthetic end to end | — | 30 raters → decision table; a 12-rater export → 1,800 score rows → report |
| Removed checks caught (#99) | — | leave-one-out: 3 failing tests; eligibility check: 3 failing tests |

**Q: How would I describe it in one line?**
Implemented a pre-registered offline evaluation (NDCG, paired bootstrap CIs, Holm) with baselines and a built-in
small-sample stop, validated on synthetic data before any real rating.

**Evidence:** PRs #190 (#94), #201 (#99); `analysis/model_eval/`, `apps/web/src/engine/eval/`.

## 42 · 2026-12-20 · Can the product metrics be read straight from the event log?
Area: data engineering

**Q: What was the situation?**
PRD metrics M1–M9 were defined and their events were logged, but nothing computed them.

**Q: What problems did it raise?**
The metrics read every user's events, so no client may query them; feedback moved to Recently eaten, so M7's
definition no longer fit.

**Q: What options did we weigh, and what did we decide? Why?**
Nine SQL views over `app_events`, `security_invoker` and readable by `service_role` only; M7 became answered ÷ opened.
Each view is tested against hand-computed values from a seeded event log, plus the empty case.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Metric views | 0 | 9 (plus a Today-session helper) |
| Tests | 0 | 16 (15 fail without the migration) |

**Q: How would I describe it in one line?**
Turned the product event log into nine tested, access-restricted SQL metric views.

**Evidence:** PR #202 (#112); `supabase/migrations/20261220060000_metric_views.sql`.

## 43 · 2026-12-20 · Sprint 5 closed: learning loop
Area: platform, product, data science

**Q: What was the situation?**
Sprint 5 planned 17 issues: My Taste, feedback, Picks Refreshed, Why this, swaps, the recipe checker, the evaluation
harness and LLM allergen labels.

**Q: What problems did it raise?**
A standalone PR's live migration made in-flight wave migrations "older" and forced a renumbering; a wave PR merged
before its live migrations; the e2e server once inherited a real DeepSeek key; the secrets scan flagged test UUIDs.

**Q: What options did we weigh, and what did we decide? Why?**
See [`sprints/sprint-5-retro.md`](sprints/sprint-5-retro.md). Five hooks now enforce rules that agents used to have
to remember (PR #196).

**Q: What changed? (before → after, with numbers)**
| | Sprint start | Sprint end |
|---|---|---|
| Planned issues closed | 0 of 17 | 15 of 17 (#96 waits for the owner's spot check; this close is the 17th) |
| PRs merged | — | 3 wave PRs + 3 own PRs + 2 small PRs + 1 pulled-forward Sprint 6 PR |
| Web unit tests | 1,839 | 3,524 (PR #202 after merging `main`; 1,229 of them from the recipe checker) |
| DB tests | 330 | 367 (#112 branch, largest recorded) |
| e2e tests | 65 | 125 (#82 branch, largest recorded) |
| pytest (collected) | 620 | 653 (`main` at `cb479c5`) |
| Analysis tests | 35 | 70 |
| Hook tests | 0 | 18 |
| Migrations in the repo | 19 | 25 |
| Migrations on live | 14 | 25 (all applied with the owner's approval) |

**Q: How would I describe it in one line?**
Delivered the learning loop, a fail-closed recipe checker, an idempotent meal log and a pre-registered evaluation
harness in 3 wave PRs and 3 owner-reviewed safety PRs, and brought the live database level with `main`.

**Evidence:** [`sprints/sprint-5-retro.md`](sprints/sprint-5-retro.md), PRs #190, #194, #196–#202.

## 44 · 2026-12-20 · Does one person's tasting agree with the LLM labels?
Area: data science

**Q: What was the situation?**
The human annotation study (audit §7b, AC-11-21) needs 3–5 raters per dish; only one rater, the owner, had scored
37 of the 40 sample dishes (626 values). The LLM side was the 3-run mean from the self-consistency study.

**Q: What problems did it raise?**
- *One rater:* no human–human α, so none of the §7b keep/drop/merge rules can be applied.
- *Scale mismatch:* the LLM rates on 0–1 and serving temperature on a linear scale; the owner rates 0–10 and picks one
  of 5 temperature categories.
- *Forking paths:* with 17 dimensions it is easy to pick the reading after seeing the numbers.

**Q: What options did we weigh, and what did we decide? Why?**
Treat it as a labelled pilot: pre-register the metrics and a screening flag (ρ CI upper bound < 0.5 "LLM likely
off", lower bound ≥ 0.5 "agrees", else "unclear") in a commit of its own before computing anything, rescale the LLM
explicitly (×10; temperature to round(4 × mean)), and write only per-dimension aggregates to the repo.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Dimensions with a human check | 0 of 17 | 17 of 17 (one rater) |
| "agrees" / "unclear" / "LLM likely off" | — | 9 / 8 / 0 (serving temperature by weighted κ 0.81) |
| Weakest group | — | the four textures: ρ 0.50–0.70, owner–LLM α 0.43–0.59 |
| bitter dishes rated ≥ 5 | — | 1 of 37 (§7b restore rule needs ≥ 5 of 40) |
| Merge pairs with owner ρ ≥ 0.8 | — | 0 of 4 |
| Analysis tests | 70 | 95 |

**Q: How would I describe it in one line?**
Ran a pre-registered single-rater pilot of human versus LLM flavour labels with bootstrap CIs, finding taste and
aroma aligned and texture the weak spot, without over-claiming from one rater.

**Evidence:** [`research/2026-12-20-annotation-pilot.md`](research/2026-12-20-annotation-pilot.md),
`analysis/annotation_pilot/outputs/`.

## 45 · 2026-12-20 · How do we make the human taste ratings more reliable and shorter?
Area: data science

**Q: What was the situation?**
The human annotation study (7b) asked raters for a 0–10 number per dish and dimension on 40 dishes. The owner's own
pilot (37 dishes) showed it is long and that a lone number is hard to keep consistent.

**Q: What problems did it raise?**
Rating scales suffer from per-rater scale use and drift; 40 dishes × 15 dimensions does not fit one sitting on a phone.

**Q: What options did we weigh, and what did we decide? Why?**
Keep 0–10; best–worst scaling; or band + order. The owner chose band + order per dimension (5 bands with the frozen
anchors as examples, then order inside each band; the 0–10 score follows from band and position): comparative
judgements are more reliable, and unlike best–worst scaling it gives absolute scores directly. The sample shrinks
to 20, picked from the 40 by a rule pre-registered before it was run: an exact integer program over catalog and
LLM data only (never the owner's ratings), seeded tie-break. The owner's 0–10 scores stay as a method baseline.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Dishes per rater | 40 | 20 (14 mains + 6 others, 17 regions, 3 unfamiliar extremes) |
| Dimensions with enough range (dishes at 0 and at ≥ 0.5) | 17 of 17, ≥ 3 each | 17 of 17, ≥ 2 each (zeros exempt for salty, hardness, adhesiveness, as before) |
| ρ ≈ 0.6, 95% CI half-width | 0.22 | 0.33 (the honest cost of a shorter session) |
| Analysis tests | 70 | 86 |

**Q: How would I describe it in one line?**
Redesigned a human labelling study from absolute ratings to band-then-rank comparisons and pre-registered a
deterministic, constraint-optimal 20-item sample (integer programming), stating the power cost up front.

**Evidence:** `docs/research/2026-12-20-annotation-v2-protocol.md`, `analysis/annotation_v2/`.

## 46 · 2026-12-20 · Should Today rank by more than taste fit?
Area: data science, product

**Q: What was the situation?**
Today scores dishes by taste fit, hunger and a few slot rules. It has no dish-level prior, so for a brand-new user a
dish few people warm to quickly competes equally with crowd-pleasers. The owner proposed a prior weighted by what we
learn about each user.

**Q: What problems did it raise?**
Any prior must respect "every culture at full size" and "steer with food", and must never weaken dietary filters.
The frozen evaluation study mostly measures dishes people have already eaten, so it cannot judge a change aimed at
unfamiliar dishes.

**Q: What options did we weigh, and what did we decide? Why?**
[`research/2026-12-20-recommendation-rules.md`](research/2026-12-20-recommendation-rules.md) compares five options
with evidence from 16 products and the research literature:

1. taste fit only;
2. a fixed fame prior;
3. a challenge prior with learned openness and a level-3 cap;
4. a bandit stretch slot;
5. hide challenging dishes by default, with an opt-in rule.

Proposed, not decided: the third option, staged. It uses a 0–3 challenge rubric that names no place, exempts home
picks and keeps fame out of the score. Eight open decisions wait for the owner.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Written rubric for "acquired taste" dishes | none (binary `gated` flag on 126 of 2,237 dishes) | 0–3 rubric proposed, based on ingredients and preparation only |
| Measured fame bias | unknown | Wikidata covers 1,273 of 2,237 dishes (57 %); median fame per cuisine region ranges from 4 to 27 language editions |
| Pre-written criteria for a ranking prior | none | 5 exploratory checks (E1–E5) |

**Q: How would I describe it in one line?**
Compared five ranking strategies for new users and challenging foods, measured how a fame prior would favour some
cultures, and proposed a staged guardrail that treats every culture alike, with checks written before any data.

**Evidence:** `docs/research/2026-12-20-recommendation-rules.md`.

## 47 · 2026-12-20 · What should a brand-new user's first six picks be?
Area: data science, product

**Q: What was the situation?**
Round 1 (entry 46) proposed a challenge-level guardrail for Today but left the first session open: with only a home
region, three favourites, dietary rules and heat, how can the very first batch be both safe and accurate? Four
parallel round-2 studies looked at it from different sides: our own interviews and public user voice, the engine
and catalog, the research literature (46 sources) and 29 competing products.

**Q: What problems did it raise?**
- *Cold start:* a scratch simulation (36 cuisine regions × 40 onboarding draws) showed the fit gap between the 1st
  and 6th main is a median 0.012, below the 0.02 seeded jitter, so the seed, not the taste, picks the six; a median
  0 of the top six came from the user's home cuisine.
- *Unobserved familiarity:* nothing in onboarding says which dishes a user has eaten or how open they are.
- *Evaluation without users:* about 20 raters can only detect NDCG differences of about 0.06–0.13, and the Today seed
  is not logged, so no batch shown so far could be evaluated off-policy.
- *Five documents, overlapping proposals:* two studies both numbered their checks F1–F9, and the same optional
  onboarding step appeared in all four.

**Q: What options did we weigh, and what did we decide? Why?**
[`research/2026-12-20-recommendation-synthesis.md`](research/2026-12-20-recommendation-synthesis.md) merges the five
documents. All four round-2 studies endorse a session-1 portfolio (Taste of home, two familiar neighbours from the
user's home and favourites' cuisines, one bridge dish tied to a named favourite by a verified fact, top-score picks),
chosen inside the band of equally good dishes, after the dietary filter, with no challenge level ≥ 2 outside the
home slot. After session 1, round 1's learned-openness penalty takes over. Within-region fame is at most a fallback
for familiar slots and never enters the score. Proposed, not decided: 19 owner decisions with defaults.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Research documents on ranking | 1 (round 1) | 5, plus one synthesis |
| Pre-registered criteria | 5 (E1–E5) | 47 stated across the five documents, merged into 32 checks (15 replay rules, 8 data, 9 people) |
| Open owner decisions | 8 (round 1) + 5 (competitors) | 19 merged, each with a default; round-1 verdicts: 5 keep, 3 change, 0 drop |
| Fit cost of 2 familiar slots in the first batch | unknown | median 0.009 (below the 0.02 jitter) |
| Logged fields that make Today batches evaluable later | none (seed unlogged) | proposed: seed, snapshot id, slot kind, band size, propensity |

**Q: How would I describe it in one line?**
Synthesised four parallel research streams (user, technical, literature, competitive) into one cold-start design
for a food recommender, with 32 pre-registered checks and a logging plan that makes later off-policy evaluation possible.

**Evidence:** [`research/2026-12-20-recommendation-synthesis.md`](research/2026-12-20-recommendation-synthesis.md),
[`research/2026-12-20-rec-users.md`](research/2026-12-20-rec-users.md),
[`research/2026-12-20-rec-technical.md`](research/2026-12-20-rec-technical.md),
[`research/2026-12-20-rec-literature.md`](research/2026-12-20-rec-literature.md),
[`research/2026-12-20-rec-competitors.md`](research/2026-12-20-rec-competitors.md).

## 48 · 2026-12-20 · How does a card explain a dish that was born far from its cuisine?
Area: data engineering, product

**Q: What was the situation?**
37 dishes (Chinese-American, British-Indian, Korean-Mexican and others) sat in a catch-all cuisine region,
"Diaspora & fusion"; one of them had no place at all, and no dish said whether it was traditional or a newer blend.

**Q: What problems did it raise?**
A place line alone mislabels a fusion dish, and an origin story is the riskiest generated text on a card: origins
are often contested and can touch national identity.

**Q: What options did we weigh, and what did we decide? Why?**
The owner chose one extra word on the place line ("Fusion") plus a one-line blurb that carries the story, with an
Origin block in the detail sheet. The data comes from two sources: a small reviewed seed that moves 35 of the 37
dishes to the place it was created (dish ids unchanged, so favourites and stamps keep working) and fixes its kind,
and a one-time LLM draft for every dish's story and blurb behind a 100-row owner spot check. A contested origin is
`shared` ("Eaten across ...") and never picks a winner. dbt tests and table checks enforce the rules between kind,
places and text.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Dishes with an origin kind | 0 | 35 from the seed after owner review (23 diaspora, 4 fusion, 4 modern, 4 shared; 2 community dishes left unplaced); the rest wait for the owner's draft run |
| Dishes with no place | 7 | 6 |
| Origin rules enforced as error-severity tests | 0 | 7 (one singular dbt test with 7 rules, plus accepted values and place references), 7 broken fixtures + 1 allowed |
| dbt build on the seed catalog (offline, throwaway Postgres) | — | PASS=448, WARN=5, ERROR=0, published to the app tables |

**Q: How would I describe it in one line?**
Added origin kinds, inspired-by places and gated origin stories to the dish catalog, so fusion and diaspora dishes
are explained in one word without ever taking a side on a contested origin.

**Evidence:** #210; `pipeline/src/flavor_pipeline/origins.py`, `origin_draft.py`,
`supabase/migrations/20261220130000_dish_origins.sql`, `data/seed/catalog/dish_origins.csv`.

## 49 · 2026-12-21 · Did band-then-rank make one rater's taste labels steadier?
Area: data science

**Q: What was the situation?**
The owner completed the new band-then-rank annotation study (entry 45) on its 20 dishes: 17 dimensions, 340
answers. The same person had typed 0–10 scores for the same dishes a day earlier, and an LLM had labelled them too.

**Q: What problems did it raise?**
One rater cannot give human–human agreement (α), so none of the pre-registered keep / drop / relabel / merge rules
can be applied. With 20 dishes a ρ of 0.8 still has a CI reaching down to 0.5. And a same-person retest a day apart
mixes method effects with memory.

**Q: What options did we weigh, and what did we decide? Why?**
We committed the single-rater analysis plan (the protocol's items one rater allows, plus clearly labelled
descriptive views) and its tested code before running it on the data. Every result carries a 10,000-resample
bootstrap CI; no new pass bar was added after seeing the numbers. The owner also fixed a rating rule for ambiguous
dishes (rate the typical version, eaten the usual way), now in the protocol and on the study screen, so future
raters rate the same thing.

**Q: What changed? (before → after, with numbers)**
| | 0–10 scores (same 20 dishes) | Band-then-rank |
|---|---|---|
| Dimensions where ρ vs LLM has its whole CI ≥ 0.5 | 8 of 16 | 6 of 16 (no paired change distinguishable from 0) |
| Distinct scores per dimension | 5–8 | 10–20 |
| Same-band answers between the two sessions | — | 60–95 % exact, 95–100 % within one band |
| Method check ρ (same rater, two methods) | — | 0.84–0.95 for 12 dims; hardness 0.55 (0.07–0.87), elasticity 0.61 (0.12–0.91) |
| Analysis tests | 111 | 120 |

Fracturability (owner self-consistency 0.89 vs LLM 0.45) and sour_ferment (0.84 vs 0.51) look like real
owner–LLM disagreements rather than rater noise; hardness and elasticity look unstable for the rater too.

**Q: How would I describe it in one line?**
Ran a pre-registered single-rater method comparison of absolute vs band-then-rank taste labels with bootstrap CIs,
separating dimensions where the model disagrees with a self-consistent human from dimensions the human cannot rank
reliably either.

**Evidence:** `docs/research/2026-12-21-annotation-band-rank-results.md`, `analysis/annotation_v2/analyse_band_rank.py`,
`analysis/annotation_v2/outputs/`.

## 50 · 2026-12-21 · How should Swipe and the app's look change after the design reviews?
Area: product and design

> **Update 2026-12-24:** the Swipe part of this entry (Want to try / Not for me / Had it) was superseded on 2026-12-23 by the shared answer scale (Crave / Would order / Wouldn't order / No impression, `docs/features/12-taste-model.md`) and reverted in PR #238 before merging. The look decisions stand, adjusted as in decisions.md 2026-12-24.

**Q: What was the situation?**
Two design reviews (PR #218) found the built app quieter than the prototype: no illustrations, few payoff moments,
and feedback that lived only in toasts. Separately, the owner found Swipe's three actions (Nope / Curious / Want to
try) unable to serve Swipe's two jobs: rating dishes already eaten and discovering dishes to try.

**Q: What problems did it raise?**
Curious had no visible effect; Nope mixed "ate it, disliked it" with "don't fancy it"; and there was no way to give
the strongest taste signal, "I've had it and loved it". On the visual side, the prototype's liveliness came with a
sticker look and long decorative motion that the audit had rightly removed.

**Q: What options did we weigh, and what did we decide? Why?**
Swipe: four flat buttons (too crowded) and separate rate / discover modes (the app does not know what the user has
eaten) were rejected. Chosen: right Want to try, left Not for me, up Had it, which turns the card to Loved it / It was
fine / Not for me, mirroring the rating study's structure (AC-11-32). Had it never logs a meal or stamps. Look:
direction B "Passport ink" with C's liveliness in content (dish-form icons, heat chillies, softened region tiles), a
Mango hero band only on the two payoff screens, Ube only on controls, and motion only at key moments.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Swipe actions | 3 (one with no visible effect) | 3 + a 3-answer Had it side |
| Named motions | 7 | 13, each with a Reduce Motion fallback |
| Acceptance criteria rewritten / added | — | 13 rewritten, 14 added (AC-03-26..29, AC-02-35..39, AC-05-27, AC-06-18, AC-11-39..41) |
| decisions.md rows | — | 16 new, each citing its research section |
| Implementation issues | — | 14 (2 Swipe, 12 design), docs first, code after owner review |

**Q: How would I describe it in one line?**
Turned two UX/visual research reviews and an owner product call into a spec change with explicit signal weights,
a motion budget with accessibility fallbacks, and an approval-gated asset pipeline before any code.

**Evidence:** `docs/features/03-swipe.md`, `docs/DESIGN.md` (sections 4.2.1, 4.6, 7), `docs/decisions.md` rows dated 2026-12-21.

## 51 · 2026-12-24 · Sprint 6 closed: recipes, account controls, studies
Area: platform, product, data science

**Q: What was the situation?**
Sprint 6 planned 17 issues: recipes with rule checks, Start over and Delete account, the privacy page, main-flow and
accessibility tests, metric views, the annotation study and model comparison, and the launch to friends.

**Q: What problems did it raise?**
The end-to-end specs found two real bugs (stale picks after `/today?start=1`, #206; a double meal log in the read
window, #212). Both studies need raters other than the owner, so they stayed a one-rater pilot. The e2e and axe runs
were local only, not in CI.

**Q: What options did we weigh, and what did we decide? Why?**
See [`sprints/sprint-6-retro.md`](sprints/sprint-6-retro.md). The annotation method moved to band-and-order on 20
dishes to make rating shorter (PR #209); #108, #109 and #113 are carried over, with the milestone to be set by the owner.

**Q: What changed? (before → after, with numbers)**
| | Sprint start | Sprint end |
|---|---|---|
| Planned issues closed | 0 of 17 (#99 and #112 already merged in Sprint 5) | 13 of 17 (#108, #109, #113 carried over; this close is the 17th) |
| PRs merged | — | 2 wave PRs + 2 own live-DB PRs + 4 follow-up PRs + 1 study write-up PR |
| Web unit tests | 3,524 | 3,794 (PR #214) |
| DB tests | 367 | 390 (PR #214) |
| e2e tests | 125 | 170/170 (PR #214; PR #221 later recorded 178 of 179 with one keyboard flake) |
| Analysis tests | 70 | 111 (PR #209) |
| pytest, hook tests | 653, 18 | not recorded |
| Migrations in the repo | 25 | 29 |
| Migrations on live | 25 | not queried by this close |
| Annotation pilot (1 rater) | — | 340 band-and-order answers; 6 dimensions plus serving temperature agree with the LLM, 10 unclear, 0 "LLM off" (PR #221) |

**Q: How would I describe it in one line?**
Shipped fail-closed AI recipes, a schema-driven Start over and Delete account, and end-to-end and accessibility specs
that caught two real bugs, while keeping the model study honestly labelled as a one-rater pilot.

**Evidence:** [`sprints/sprint-6-retro.md`](sprints/sprint-6-retro.md), PRs #203, #207–#209, #211, #214, #216, #217, #221.

## 52 · 2026-12-25 · How was it? moved to the shared answer scale (#252)
Area: product, safety

**Q: What was the situation?**
The "How was it?" sheet still used the retired Loved it / It was fine / Not for me scale and five old reason chips.
AC-04-01, AC-04-07, AC-04-08 and AC-04-16 now ask for the shared scale (Crave, Would order, Wouldn't order) with the
chips Too spicy, Too sweet and Don't show again, and for answers that move the dish between lists.

**Q: What problems did it raise?**
Undo had to put back exactly what the answer changed, even with several meals of one dish (review rounds 1 and 2).
Two quick Undos of one dish could race, so Undo is now serialised in the client. The two picker chips (AC-12-05) cannot
record anything until the shared pickers exist, so the owner took them off the screen for now (TCR-1). Chips that
wrapped had overlapping 44 pt tap areas, fixed in round 4. "Don't show again" is stored but does not hide the dish
until #266 reads the new lists (owner, 2026-12-25).

**Q: What options did we weigh, and what did we decide? Why?**
Cross-tab Undo race: a client queue now, no migration; a server-side lock stays a known issue. Picker chips: left off
rather than shipped as toggles that do nothing. #252 does not wait for #266: the owner accepted the gap and it is in
`known-issues.md`. Old answers are mapped on the server (loved to Crave, not_for_me to Wouldn't order, fine to no
answer) and old rows are not rewritten (AC-11-48).

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Answers on the sheet | 3 (Loved it, It was fine, Not for me) | 3 (Crave, Would order, Wouldn't order) |
| Reason chips on the screen | 5 old chips | 3 (the server accepts all 5 shared chips) |
| Tests written for the issue (`tests.md`) | none | 54 entries: 42 in round 1, 6 in round 2, 5 in round 3, 1 in round 4 |
| Web unit tests, full run | not recorded | 4,930 passed, 8 skipped, 1 todo (205 files) |
| DB tests, full run (round 1) | not recorded | 475 passed (28 files) |
| E2E, `feedback-answers.spec.ts` | not recorded | 6 passed |
| Review rounds | | correctness 3 (CHANGES, CHANGES, PASS), a11y 2 (CHANGES, PASS), safety 1, design 1 |
| Findings | | 5 blocking, 18 minor, counted per review round; the blocking ones are fixed or owner-accepted |
| Test change requests | | 2, both accepted |

**Q: How would I describe it in one line?**
Moved the feedback sheet to the shared answer scale with list moves and an Undo that restores exactly what an answer
changed, and kept the open gaps (Don't show again before #266, a cross-tab Undo race) written down.

**Evidence:** `docs/features/04-feedback.md` (AC-04-07, AC-04-08, AC-04-09, AC-04-16), `docs/design/app/feedback-*.png`,
`docs/known-issues.md` rows dated 2026-12-25, commits `2fbb2a4` to `db5aea7`.

## 53 · 2026-12-25 · The taste-model engine wired into Swipe and Today (#266)
Area: product, safety, data science

**Q: What was the situation?**
The taste model (AC-12-xx) existed as pure engine code, but Swipe and Today still ranked with the old rules and wrote the
old signal kinds. #266 puts the engine behind both screens: Swipe builds its stacks from the model and stores answers on
the shared scale, Today builds its six slots with it, and "Picks refreshed" names what changed.

**Q: What problems did it raise?**
Review round 1 found two blocking bugs. One "How was it?" answer from #252 was replayed up to 5 times (the feedback row,
one signal per chip, and the list row), which multiplied P(eaten) each time. And a same-day refresh could put 4 dishes
in Cook at home, where the limit is 3. The safety reviewer found that Picks Refreshed now names dishes and had no test
that a refused dish never appears. Fixtures without the taste-model fields produced no batch at all, because a dish
without them is hidden (owner answer 3), so 62 old tests needed changes.

**Q: What options did we weigh, and what did we decide? Why?**
One answer counts once: the feedback row is the answer and its chips are attributes (owner). Cook at home is capped at 3
in every fill pass and an overflow dish goes to Eat out. Old Swipe Nope rows are Not for me, like their twins (owner).
Swipe "Want to try" on My Taste's Want to eat list waits for #253, with the data kept (owner). A user with no scale
answers gets the 10 starter cards in normal Swipe (owner). Picks Refreshed wording approved as written (owner). The new
`meal_eligible` column comes from #281, so #266 merges after it.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Tests failing on the old fixtures (implementer round 1) | | 62 in 5 files, fixed through 8 test change requests |
| One answer with 2 chips and Don't show again | up to 5 events, family boost 1.3 to the 4th = 2.856 | 1 event, family boost 1.3 |
| Cook at home on same-day refresh | 451 boards with 4 picks in the probe | property test over 1,000 seed pairs: never more than 3 |
| Web unit tests, full run | 4,983 passed, 5 intended failures (test round 2) | 5,053 passed, 0 failed (test round 6) |
| DB tests after `db:reset` (swipe, recheck, not-for-me-rules) | | 14 passed, 3 skipped (CI-only guards) |
| Review rounds | | correctness 2 (CHANGES, PASS), safety 2 (CHANGES, PASS) |
| Findings | | 3 blocking (all fixed), 8 minor counted per review round; 5 minor written to known issues |
| Test change requests | | 2 (8 requests plus 1 new test in round 1; 1 in round 3) |

**Q: How would I describe it in one line?**
Swipe and Today now run on the taste model, with each answer counted once, Cook at home capped at 3, and the
remaining gaps (My Taste lists, unpaged Not for me read) written down.

**Evidence:** `docs/features/03-swipe.md`, `docs/features/12-taste-model.md`,
`docs/known-issues.md` rows A29 to A33, `docs/decisions.md` row for 2026-12-25 (#266), commits `2ade274` to `52145b7`.

## 54 · 2026-12-26 · Do Today's swaps follow the same rules as Today's picks? (#286)
Area: product

**Q: What was the situation?**
After #266, Today ranked its picks with the taste model but the swap chips (Spicier, Milder and so on) still chose
the other dish with the old fit.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A swap could offer a dish that the picks would never show, so one screen had two rankings and two sets of filters.
The correctness review then found that on a Cook at home card a dish with no make time counted as within the time
limit: in its probe, a Peckish Spicier swap chose a dish with no make time (score 0.9) over a 10-minute one (0.5).

**Q: What options did we weigh, and what did we decide? Why?**
Swaps now use the same filter step and score as Today (AC-12-12, AC-12-13, AC-12-15), keep families distinct and
apply P_FLOOR (AC-12-16, AC-12-23), and never offer again the dish just swapped out (AC-02-21). On Cook at home a
dish with no make time or over the limit is dropped, not ranked last, and the chip hides when nothing is left
(AC-12-17, AC-02-06, AC-02-20). These are coordinator defaults of 2026-12-26. The onboarding replacements moved to
#250, so this change has no migration.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Swap ranking | old fit | the taste-model score and filters used by Today |
| Failing tests for the swap slot rules (test round 2) | 3 failed, 5,080 passed, 8 skipped | 0 failed |
| Failing tests for the Cook time rule (test round 3) | 3 failed | 0 failed, after `da6da36` |
| Web unit tests (without DB tests) | | 5,091 passed |
| Migrations | | none |
| Findings | | correctness 1 blocking (fixed in `da6da36`), 3 minor; safety 0 blocking, 1 minor (test added) |

**Q: How would I describe it in one line?**
Put Today's swaps behind the same ranking, safety filters and cook-time limit as its picks.

**Evidence:** `apps/web/src/engine/today/swaps.ts`, `apps/web/src/server/swaps/swaps-taste.test.ts`,
`apps/web/src/engine/today/swaps.test.ts`, `docs/decisions.md` rows for 2026-12-26 (#286), commits `648b58b` to
`7801f01`.

## 56 · 2026-12-26 · Dish-form icons, the wide Today tile and answer icons (#285, covers #233)
Area: product

**Q: What was the situation?**
The signed-off 14-row `eat_format` to icon table (DESIGN 4.6) was not built: tiles showed a food emoji or a line
fork-and-knife, the Today card still used the small square tile, and the three How was it? buttons had no icons
(DESIGN 6.7).

**Q: What problems did it raise?**
The icons are third-party files, so their origin and safety had to be checkable. A value outside the 14, including a
key such as `__proto__`, must still draw a picture. One new end-to-end test failed because it measured the buttons
while the sheet was still sliding up, so it reported an overlap that was not there.

**Q: What options did we weigh, and what did we decide? Why?**
Vendor the Microsoft Fluent Emoji "Flat" SVGs (MIT) pinned to a commit, with a licence and a sha256 per file, and no
npm package (decision 2026-12-21). A non-null `eat_format` outside the 14 draws the plate. The wide tile is opt-in from
the Today card only; other surfaces keep the small square. #233 was closed as a duplicate and built here. The test
writer changed the test to measure the settled sheet and kept every assertion.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Dish-form icon files in the app | 0 | 14 (sha256 of all 14 matched upstream in review) |
| Today card tile | 64 px square (`--spacing-tile-md`), origin beside it | full card width, 120 px high (`--spacing-tile-lg`), icon 66 px, origin under it |
| Answer buttons with an icon | 0 of 3 | 3 of 3 |
| Web unit tests (without DB tests) | | 5,144 passed, 8 skipped, 214 files (`25db970`) |
| Design token check | | 0 problems (97 tokens, 60 contrast pairs, 380 files) |
| "DESIGN 6.7 icon" end-to-end test | 3 of 3 runs failed (measured mid-animation) | 3 of 3 passed |
| Review | | correctness PASS and design PASS in round 1; 0 blocking findings |

**Q: How would I describe it in one line?**
Added pinned, checksummed dish-form icons with a safe fallback and a full-width Today tile, passing correctness and
design review in one round.

**Evidence:** `apps/web/public/dish-forms/SOURCE.md`, `apps/web/src/features/dish-card/dish-form-icon.ts`,
`docs/DESIGN.md` 4.6 and 6.7, `docs/decisions.md` rows for 2026-12-24 and 2026-12-26 (#285), commits `5d76be6` to
`ffc1170`.

## 57 · 2026-12-26 · One tile hue per cuisine region, kept as data (#235)
Area: data engineering, product

**Q: What was the situation?**
The dish tile hue came from a hash of the place (AC-11-41 asked for a hue per cuisine region, AC-02-38), and Swipe
hashed differently from the other surfaces (`countryCode ?? region`).

**Q: What problems did it raise?**
A hash can split one region across several colours and give neighbouring cuisines near-identical ones. A new column
also had to reach every dish loader, and the loaders that select it fail on a database without the migration, so the
live order matters. Every fixture build failed the new coverage check until the fixture used a real catalog region.

**Q: What options did we weigh, and what did we decide? Why?**
Hand-pick 36 hues in a seed (`data/seed/places/region_hues.csv`) on a 10-degree grid, with bordering regions and
regions likely to show together at least 80 degrees apart. dbt tests of error severity cover range, uniqueness and
coverage (a seed region with no dish only warns); `region_tile_hue` flows to `marts.dim_dish` and `public.dishes`.
Dishes without a region hue keep the per-place hash. The tile tokens are unchanged, so no code treats a region
specially.
## 58 · 2026-12-26 · One shared ingredient and version picker, with a re-ask (#282)
Area: product, safety, database

**Q: What was the situation?**
"How was it?" shipped in #252 without "Has something I don't eat" and "Not the version I know", because neither chip
could record anything without a picker. The engine could use a version choice, but no table stored one.

**Q: What problems did it raise?**
A picked ingredient stored as the full phrase ("fresh cilantro") would skip only dishes with that exact phrase. Review
round 1 found one blocking bug: the new table let a signed-in user update every column, not `undone_at` alone. It also
found that tapping one ingredient row could write a term from another row, and that a failed Undo after a re-ask could
leave the answer and the version choice half reverted. The next round found that two rows with the same title could
write fewer terms than the row promised.

**Q: What options did we weigh, and what did we decide? Why?**
Store the lexicon group's canonical term, and every group's term when there are several: it excludes more, never less.
Re-ask about the chosen version in the same sheet (coordinator default, pending owner UI sign-off). Keep undone version
choices, so Undo restores the earlier one. Undo the version choice first and the answer second, so a failure can be
retried. The eligibility core is unchanged.
## 57 · 2026-12-26 · Eat this now confirms itself: Stamped line, check draw-on, stamp ring (#226)
Area: product

**Q: What was the situation?**
Eat this is the only way to log a meal and earn a Passport stamp, and iPhone Safari plays no haptic. The 2026-12-21
design decision asked for a visual confirmation near the tap.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The ring needs to know whether the person has already seen a stamp, on two screens. The line needs a place name that
matches the places table (AC-06-12) without adding a second source for it.

**Q: What options did we weigh, and what did we decide? Why?**
"Seen" could be a new per-stamp flag or could be read from the visit events already logged. The newest
`my_taste_opened` or `passport_opened` event is used, so no schema change or migration was needed. The place comes
from the Today card's model, not from the eat answer.
## 59 · 2026-12-26 · A regression catalog the taste engine can be checked against (#280, #246 follow-ups)
Area: data engineering, data science

**Q: What was the situation?**
AC-12-21 checks the engine against the owner's own labels and 7 benchmark dishes, but nothing exported a catalog
file for that run from the published catalog, and the #246 review had left follow-ups: check (c) passed with missing
benchmarks, a label on a non-shown version of a dish did not count, and the repo guard let through some paths that
git would commit.

**Q: What problems did it raise?**
- *Privacy:* the benchmark dishes very likely come from the owner's own taste test, and the repo is public.
- *Data completeness:* a dish with a missing layer-3 slot would give a ranking that looks valid but is not.
- *Version identity:* a user can rate a version that Today does not show, and two ratings can land on one shown dish.

**Q: What options did we weigh, and what did we decide? Why?**
Commit the benchmark file, or keep it outside git. It stays outside, passed by path with a sha256 check, and fixtures
use synthetic ids. The exporter writes nothing and reports the count when a required value is null. A label counts
for the concept's shown version, and two labels on one shown version count once. Dish-id lines for remapped labels
print only behind a local-only flag, never with label values.
---

## 61 · 2026-12-26 · New Swipe card answers: Crave star, No impression, edge labels (#248)
Area: product

**Q: What was the situation?**
The server already stored the shared four-answer scale (#266), but the Swipe screen still offered Nope, Curious and
Want to try, with an old first-visit tip.

**Q: What problems did it raise?**
A user's answer must map to one stored value from every input (drag, button, key, sheet), or the taste data mixes
two scales. The No impression path brings dishes back after a cooldown, so it must not bring back a dish that breaks a
rule added since. A star in the card's corner also competes for space with the origin line.

**Q: What options did we weigh, and what did we decide? Why?**
The first build kept the small tile and padded the origin line to make room for the star. Design review blocked it:
"Democratic Republic of the Congo" was cut off. The fix draws the header as DESIGN 5.8 says (large centred tile,
origin line under it, free to wrap). Under Reduce Motion, the pressed fill replaces the button's scale cue, also during
a drag.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Source of a catalog dish's tile hue | hash of the place | one hand-picked hue per region, 36 regions |
| Separation of listed neighbour pairs (84) | not controlled | at least 80 degrees |
| dbt build on fixtures | | 528 pass, 2 warnings, 0 errors |
| Tests in review | | correctness: 527 Vitest tests in 35 files passed; safety: 407 in 23 files and 17 pytest tests passed |
| Review | | correctness, safety and design PASS in round 1; 0 blocking findings |

Not yet on live: the owner applies `20261226235000_region_tile_hue.sql`, then `dbt build` and `publish`, and merges.

**Q: How would I describe it in one line?**
Moved tile colour from a hash to a tested 36-row dbt seed carried through the warehouse to every app surface, with
range and coverage gates before publish.

**Evidence:** `data/seed/places/region_hues.csv`, `pipeline/dbt/models/marts/_region_hues.yml`,
`supabase/migrations/20261226235000_region_tile_hue.sql`, `docs/decisions.md` rows for 2026-12-26 (#235), commits
`d1b7662` to `25981c8`.
| Picker chips in "How was it?" | 0 of 2 (3 reason chips shown) | 2 of 2 (5 reason chips) |
| Stored version choices | no table | `user_version_choices` (migration `20261226100000_user_version_choices.sql`, live database, owner merges) |
| Web unit tests, DB tests excluded or skipped | | 5,161 passed, 8 skipped (implementer round 3) |
| DB tests, picker and feedback | | 48 passed (implementer round 2; not re-run in round 3) |
| E2E `feedback-answers.spec.ts` | 1 failure in 4 of 5 parallel runs (test setup race) | 9 passed (implementer round 2; not re-run in round 3) |
| Review rounds | | 3 implementer rounds; correctness CHANGES then PASS, safety PASS, design no blocking finding |
| Findings | | 1 blocking (fixed), 19 minor counted per review round |

**Q: How would I describe it in one line?**
Built one picker that turns "I don't eat this" and "not the version I know" into safe, undoable records that Today and
Swipe use.

**Evidence:** `docs/features/04-feedback.md` (AC-04-07, AC-04-17), `docs/features/11-data-model.md` (AC-11-54),
`docs/features/12-taste-model.md` (AC-12-32), `docs/DESIGN.md` 5.9a, `docs/known-issues.md` rows dated 2026-12-26,
commits `b9efe9d` to `f62f481`.
| Confirmation on the Today card | toast and done state | plus a "Stamped · {place}" line and a check draw-on (`--duration-confirm` 300 ms) |
| New stamp | fade | plus a Mango ring draw-on (`--duration-stamp` 450 ms), once, on My Taste or Passport |
| Motion tokens added | | 3: `--ease-emphasized`, `--duration-confirm`, `--duration-stamp` |
| Vitest tests added | | 21 (17 in round 1, 4 in round 2) |
| `stamped-line.spec.ts` (e2e) | 4 failed (test round 1); 2 failed, 5 passed (round 2) | 7 passed |
| Web unit tests, without DB tests | | 5,092 passed, 8 skipped |
| Migrations | | none |

**Q: How would I describe it in one line?**
Added a visible, screen-reader-safe confirmation for logging a meal, with motion from shared tokens and no schema change.

**Evidence:** `docs/features/02-today.md`, `docs/features/06-passport.md`, `docs/DESIGN.md`, `docs/design/app/`
screenshots, `apps/web/e2e/stamped-line.spec.ts`, commits `0eb57ee` to `4b9f5f6`.
| Regression catalog export from the published catalog | no exporter | `flavor-pipeline export-regression-catalog` |
| Check (c) with 0 or 6 of 7 benchmarks | passed | fails |
| `pipeline/tests/test_regression_export.py` | 24 tests failing or erroring (no module) | 24 passed |
| Web `src/engine/eval` tests | new #280 tests failing | 100 passed (implementer), 99 passed (reviewer) |
| Web unit tests (without DB tests) | | 5,126 passed, 8 skipped, at implementation time (`8117a77`) |
| Review | | correctness PASS, 0 blocking and 4 minor findings |
| Migrations | | none |

No run on the owner's real labels and benchmarks is recorded in the handoff files.

**Q: How would I describe it in one line?**
Built a fail-closed, privacy-preserving export that lets a ranking engine be regression-tested against private human
labels without putting them in a public repo.

**Evidence:** `pipeline/src/flavor_pipeline/regression_export.py`, `pipeline/tests/test_regression_export.py`,
`apps/web/src/engine/eval/regression.ts`, `docs/features/12-taste-model.md` AC-12-21 and AC-12-31,
`docs/decisions.md` rows for #280, commits `5af5f6d` to `8117a77`.

## 60 · 2026-12-26 · One job per brand colour: the Ube and Mango rules in code (#231, part 1)
Area: product

**Q: What was the situation?**
DESIGN 4.2.1 limits where the two brand colours may appear: Ube on primary buttons and controls, Mango as a fill in
a few named places, and the two never side by side at full strength. The identity card, the flavour dots, the stamp
count badge and the progress bars did not follow it yet.

**Q: What problems did it raise?**
- *Drift:* a colour class is a one-word change that no existing test would catch.
- *Contrast:* every new text and fill pairing has to pass in light and dark, including 24 % mixes that the token
  map cannot list.
- *Spec text:* lines in DESIGN still described the old colours.

**Q: What options did we weigh, and what did we decide? Why?**
The identity card keeps its Ube fill, because the whole card is the Share button; its level capsule and progress
fill became `on-tint` mixes. Every progress fill outside that card uses the label colour, so the onboarding bar
does not change colour at its last step. A repository test now fails when full-strength Ube or any Mango appears
outside an allowed use.

**Q: What changed? (before → after, with numbers)**
| | Before | After |
|---|---|---|
| Identity card level capsule and progress fill | Mango on the Ube card | `on-tint` mixes |
| Flavour dots, stamp count badge, Swipe progress | Ube | label colour |
| Onboarding and study progress fills | Ube | label colour |
| #231 colour tests (first set) | 9 failed, 6 passed | 15 passed |
| Web unit tests (without DB tests) | | 5,223 passed, 8 skipped (`d0f5e8c`) |
| Token check | | 64 contrast pairs (2 added), 0 problems |
| Review | | correctness PASS, design PASS, 0 blocking; both before the last progress-fill change (`3bcdb4d`) |

Part 2 (the Mango hero band on the onboarding reveal and Picks Refreshed) is not built.

**Q: How would I describe it in one line?**
Turned a written colour system into code with contrast checks and a repository-wide test that stops brand colours
drifting back.

**Evidence:** `apps/web/src/design/colour-rules.test.ts`, `docs/design/token-map.json`, `docs/DESIGN.md` §4.2.1,
commits `0037085` to `3bcdb4d`.
| Swipe answers | 3 (Nope, Curious, Want to try) | 4 (Crave, Would order, Wouldn't order, No impression) |
| Long origin line on the Swipe card at 390 and 375 wide | cut off in the first build (padded line) | full, on one line |
| Detail sheet footer height | about 225 px | about 170 px |
| Swipe unit tests | 32 failed, 154 passed of 186 (test commit) | 188 passed, 13 files |
| Swipe harness end-to-end tests | not runnable (build failed on the new types) | 33 passed, 8 skipped |
| Review | | correctness PASS (0 blocking); design CHANGES twice (1 blocking each), both fixed, the last fix not re-reviewed |

**Q: How would I describe it in one line?**
Replaced a three-answer swipe deck with a four-answer scale across drag, buttons, keyboard and detail sheet, with
safety tests on the return path and a design review that caught truncated place names.

**Evidence:** `apps/web/src/features/swipe/`, `docs/features/03-swipe.md` AC-03-07, -08, -09, -31, -32, -35,
`docs/DESIGN.md` 5.8 and 7, commits `fe3ca0d` to `6c084dd`.

---

## 62 · 2026-12-27 · My Taste batch: taste tags and lists, editable homes, a milestone moment (#253, #288, #230)
Area: product

**Q: What was the situation?**
My Taste still showed tolerance bands and identity phrases, two readers of old answers disagreed, homes could only be
set during onboarding, and a first stamp or level-up looked like any other meal.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
Users can only correct the model through what they see, so the lists and the model must read the same answers. Homes
drive the Taste of home pick, so editing them is a new write path to safety-neutral but ranking-critical data: queued
saves and a two-step delete-and-upsert can lose it.

**Q: What options did we weigh, and what did we decide? Why?**
Onboarding favourites are listed in Liked for display only and stay out of replay and scoring. `user_homes` stays the
only stored copy and places come only from the places table. A failed save drops every change queued before the
failure and shows the stored list. The non-atomic write is left to its own migration PR (#320).

**Q: What changed? (before → after, with numbers)**

| | Before | After |
|---|---|---|
| My Taste profile | tolerance bands and identity phrases | taste tags with Not right and Undo, a Food rules row, Liked / Want to eat / Not for me |
| Readers of old answers | 2 that disagreed | 1 |
| Homes after onboarding | cannot be changed | add, remove with Undo, Move up / down |
| First stamp from a place, or level-up | no motion, no Share | one 400 ms stamp press; Share on the level-up toast |
| Unit tests (#288/#230 round 1 → round 2) | 5,627 passed, 8 skipped | 5,645 passed, 8 skipped |
| DB tests (round 2) | 567 passed, 5 failed | 572 passed |
| End-to-end tests run for #288/#230 | 36 passed | 37 passed |

Reviews: #253 safety PASS (its design and correctness reviews asked for changes, fixed in later rounds). #288/#230
round 1: safety PASS; correctness CHANGES (a queued save after a failed one could rewrite the database while the
screen showed otherwise, data loss); design CHANGES (the Move menu was clipped by its list group, and the screenshot
gate for the motion was incomplete). Round 2 fixed both; no re-review is on file. No migration in this batch's #288
and #230 work.

**Q: How would I describe it in one line?**
Shipped editable taste lists and home countries, with a review that caught a queued-save data-loss bug before merge.

**Evidence:** `apps/web/src/server/my-taste/`, `apps/web/src/features/my-taste/home-screen.tsx`,
`docs/features/05-my-taste.md` (AC-05-01 to AC-05-38), `docs/features/06-passport.md` AC-06-15 and AC-06-18,
commits `9f2f403` to `5ac866b`, `docs/process/agent-runs.md`.

---

## 63 · 2026-12-27 · Swipe batch recap: answers apply at Done, then Picks Refreshed (#249, #227, #234, #231 part 2)
Area: product

**Q: What was the situation?**
A Swipe batch applied itself on the last card, so the user could not check or correct the answers. Today changes had
no caption with Undo, and Picks Refreshed had no hero band.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The final answers (moves, reason chips, Want to eat, skip terms, version pick) feed eligibility and the taste model,
so they must land in one transaction or not at all. The next batch must be built from that committed state, or it can
show a dish the user has just excluded. Undo must not bring back a dish that now breaks a rule.

**Q: What options did we weigh, and what did we decide? Why?**
Done runs `finish_swipe_batch` in one transaction. After it commits, the recap is dismissed and Picks Refreshed opens
over the next Swipe state, never over the recap. A confirmed "Not the version I know" and "Don't show again" turn each
other off (last tap wins) and the server refuses both. The recap version pick waits for Done. Undo keeps the
replacement when the old dish is no longer eligible.
## 64 · 2026-12-27 · Homes are saved in one transaction (#320)
Area: platform

**Q: What was the situation?**
Onboarding step 1 and the My Taste Home screen saved a user's home list with two requests (delete, then upsert). The
#288 correctness review raised it once homes became editable after onboarding.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A failure between the two writes could leave a user with no homes or a position gap, and homes drive the Taste of home
pick. The write had no atomicity, no server-side check of place codes and no serialisation of concurrent saves.

**Q: What options did we weigh, and what did we decide? Why?**
One database function, `public.save_homes(place_codes text[])`, for both writers. It runs as `security invoker` on
`auth.uid()` with no user id parameter, so the own-row RLS stays in force and a caller cannot name another user. It
checks codes against the `places` table and takes a per-user advisory lock.

**Q: What changed? (before → after, with numbers)**

| | Before | After |
|---|---|---|
| Sheet 1 | 83 rows (81 flagged dishes on live), no random sample | 4 pending commons plus about 10 sampled unflagged dishes |
| Draft expansion rules | none | 8 |
| Owner `ok` on a reviewed draft | no per-dish approval | approves that dish while its draft hash is unchanged |
| Draft changed after the sheet, not on it | approved on the new draft (found in review) | held back |
| Full pipeline suite | 9 failed, 1,313 passed, 1 skipped (first implementation run; all 9 were test change requests) | 1,335 passed, 1 skipped; ruff clean |

Reviews: correctness asked for changes (1 blocking: the snapshot bug above), then PASS; safety PASS in both rounds.
The final re-reviews ran the composition draft tests with 145 and 152 passing (the 152-test run has no summary line
because the reviewer's time limit ended it). Nothing has switched on the live database from this change yet, so there
is no "after" count of switched dishes; fill it in after the live run.

**Q: How would I describe it in one line?**
Built a hash-pinned human approval gate for LLM-drafted ingredient data, so only drafts a spot check covered can go
live and flagged ones stay hidden.

**Evidence:** `pipeline/src/flavor_pipeline/composition_draft.py`, `data/seed/draft_expansion_rules.json`,
`supabase/migrations/20261227410000_draft_expansion_and_owner_review.sql`, `docs/features/11-data-model.md`
AC-11-55 and AC-11-56, `docs/decisions.md` (2026-12-27 rows), commits `ca2a0eb` to `dfa19cb`.
| Card menu | old answers, no picker chips | 8 items in 4 groups (AC-02-26) |
| Card after "Not the version I know" | built on the client from the old pick (review round 1) | built by the server (AC-02-36) |
| Undo of a version pick | showed the remembered card without a check (review round 2) | shows the re-checked card, or keeps the switched one |
| `version_note` in the version picker | not shown | subtitle, none when blank |
| Unit tests (round 1 → final) | 5,791 passed, 8 skipped | 5,931 passed, 4 skipped |
| DB tests (`test:db`, round 1 → final) | 571 passed, 1 failed | 579 passed |
| End-to-end tests (round 1 → final) | 215 passed | 242 passed |

Final run: build succeeded; token check 0 problems. The round 1 and final test counts are not a like-for-like
comparison, because the #249 merge came between them.

Reviews, two rounds and one safety re-check: safety CHANGES (2 blocking), then CHANGES (1 blocking: the version-pick
Undo), then PASS on `917d0af`; correctness CHANGES (3 blocking), then CHANGES (the same Undo finding); design CHANGES
in round 1 (2 blocking: lost focus, stale safety notes), not re-run. The branch carries one migration from #249,
`20261227400000_swipe_finish.sql`; the #251 and #300 work adds none and does not touch the eligibility core.

**Q: How would I describe it in one line?**
Made every card change on Today come from a fresh server-side dietary check, after independent reviews showed that
client-remembered cards could break a user's rules.

**Evidence:** `apps/web/src/server/signals/card-signals.ts`, `apps/web/src/server/picker/picker.ts`,
`apps/web/src/server/today/pick-view.ts`, `apps/web/src/features/card-menu/today-card-menu.tsx`,
`pipeline/dbt/tests/warn/assert_dim_dish_version_note_multi_version.sql`, `docs/features/02-today.md` (AC-02-36,
AC-02-42, AC-02-43), commits `6c68b51` to `917d0af`.
| End of a batch | applied on the last card | recap with four piles; applied once at Done |
| Picks Refreshed | band row | full-width hero band over the next Swipe state |
| Today Not for me / Too spicy / Too sweet | no caption on the card | caption with Undo |
| Unit tests (round 1 → final) | 5,808 passed, 4 failed, 4 skipped | 5,849 passed, 4 skipped |
| DB tests (round 1 → final) | 558 passed, 14 failed | 579 passed |
| End-to-end tests (round 1 → final) | 215 passed, 2 failed, 3 skipped | 227 passed, 3 skipped |
| Token check (final) | | 0 problems in 405 files |

The round 1 failures were tests that still expected the old behaviour (test change requests). Reviews: safety PASS in
round 1. Correctness CHANGES (a version pick together with "Don't show again" still excluded the dish), then PASS.
Design CHANGES in both rounds; the round 2 finding (tab bar missing after leaving the recap with back) was fixed in
`c169f3e`, with no re-review on file. The migration `20261227400000_swipe_finish.sql` must be live before the code.

**Q: How would I describe it in one line?**
Shipped a review-before-save step for swipe answers that applies them in one transaction, with review catching a
contradictory-answer bug that would have hidden a dish.

**Evidence:** `apps/web/src/features/swipe/recap/`, `apps/web/src/server/swipe/`,
`supabase/migrations/20261227400000_swipe_finish.sql`, `docs/features/03-swipe.md` (AC-03-17, AC-03-18, AC-03-37),
`docs/features/02-today.md` (AC-02-36), commits `00fa51e` to `c169f3e`, `docs/process/agent-runs.md`.
| A homes save | delete, then upsert (2 requests) | 1 function call, 1 transaction |
| Failure after the delete | rows lost or a position gap | rows unchanged |
| Code the `places` table lacks (onboarding step 1) | stored | refused (`invalid_input`), nothing written |
| Two saves at once for one user | not serialised | one full list wins (tested over 10 rounds) |
| `save-homes` DB tests | failing at the test commit | 26 passed |
| `save-homes` unit tests | 10 of 10 failing | 10 passed |

Full run on the implementation commit: unit 5,758 passed, 3 skipped; DB 635 passed, 8 todo. Review round 1: safety PASS
and correctness PASS, no blocking finding. The migration has been applied only to the local stack; it goes live in the
owner's live-database step, before the merge, because the app has no fallback without the function.

**Q: How would I describe it in one line?**
Replaced a two-step client write with one atomic, row-secured database function, proven by forced-failure and
concurrency tests.

**Evidence:** `supabase/migrations/20261227320000_save_homes.sql`, `apps/web/tests/db/save-homes.test.ts`,
`apps/web/src/server/onboarding/save-homes.test.ts`, `docs/features/05-my-taste.md` (AC-05-39, AC-05-40), commits
`9ae3bb8`, `6864a18`, `2846c0a`.

## 65 · 2026-12-27 · Today batch: the card menu on the shared answer scale, and version notes (#251, #300)
Area: product

**Q: What was the situation?**
The Today card menu still used the old answers (Too mild, Too heavy, Save for later), the two picker chips were not on
it, and versions of one dish carried no note that told them apart. The Swipe batch (#249) was merged into the same
branch.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A menu chip can change the dietary rules while picks are on screen. Every card already shown, including a swapped or
version-switched one, then has to be checked again, and an Undo must not bring back a card the rules now exclude.
`version_note` also became a field the UI reads, so it needed a data source and an allowed null rate.

**Q: What options did we weigh, and what did we decide? Why?**
The client no longer builds or remembers cards after a change. The server answers the card from a fresh read of the
shared eligibility function, or nothing, for a version pick and for both Undo paths. The client sends the board it
shows, which only widens what is re-checked and excluded. Today has one caption system. A missing `version_note` warns
in dbt instead of blocking the publish (AC-11-59).

## 66 · 2026-12-27 · Composition spot check: split sheet, expansion rules and owner review (#264)
Area: data engineering

**Q: What was the situation?**
The draft composition of the dishes new after the relabel load stays hidden until an owner spot check passes. On the
live data every flagged dish was forced onto the sheet: 81 flagged dishes, 83 rows and no random sample. The owner
reviewed all 83 rows: 77 `ok`, 6 `wrong` (five missing wheat, one of them also egg, and one missing sesame).

**Q: What problems did it raise?**
A sheet made only of flagged rows says nothing about the unflagged dishes. Drafts missed ingredients implied by a
form, such as wheat in a wonton wrapper. An owner's `ok` had to apply to exactly the draft she read, and review found
that the sheet-wide pass approved a dish's current draft even when no sheet had covered it.

**Q: What options did we weigh, and what did we decide? Why?**
Sheet 1 samples only unflagged dishes and flagged dishes stay hidden (owner, option B). Expansion rules in one seed
file only add ingredients. An owner `ok` approves one dish only while its draft hash is unchanged. The sheet-wide
pass approves only drafts that match the snapshot saved with the sheet; a changed dish off the sheet is held back
alone. Gluten stays `unknown` rather than changing the shared eligibility core (#327).

## 67 · 2026-12-27 · Onboarding step 5: the first swipe stack, replacements and the starting dishes (#250, #330, #329)
Area: product

**Q: What was the situation?**
Onboarding stopped at four steps: the 10-card stack was not part of it, the first batch's Done opened Picks Refreshed
instead of the reveal, and a failed Swipe Undo had no retry. PR #354 covers all three.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A No impression is not a taste answer, so it must not count towards the ten, yet any replacement card has to come from
the same eligible pool. An Undo that is stored but whose reply is lost must not undo a second swipe on retry. The
reveal also read its taste tags before step 5, so the ten answers just given could not change them.

**Q: What options did we weigh, and what did we decide? Why?**
Step 5 reuses the Swipe screen. A No impression draws one replacement from the engine's onboarding builder, at most
three, so a batch holds at most 13 cards. Undo names its card and is idempotent. A failed draw or trim after the answer
is stored is logged, not reported as a failed swipe. The tags are read again after Done, with a 2 s budget; a failed or
late read shows no tag section rather than the old tags.

**Q: What changed? (before → after, with numbers)**
Steps 1-4 of 4 → "Step n of 5", with step 5 a 10-card stack; a batch holds 1-10 → 1-13 cards (migration
`20261227440000`, two check constraints, no row changes; a live step that comes before the merge). Unit tests: 6,001
passed, 8 skipped (the coordinator reports 5,962 on `main` for #351's base); e2e 52 passed. Two review rounds; the
round-2 blocker (reveal tags read before step 5) was fixed by reading them after Done.

**Q: How would I describe it in one line?**
Built a first-run swipe step whose "no opinion" answers are replaced from the safety-filtered pool, with an idempotent
Undo and a reveal that reflects the answers just given.

**Evidence:** `supabase/migrations/20261227440000_swipe_onboarding_replacements.sql`,
`apps/web/src/server/swipe/swipe.ts`, `apps/web/src/features/onboarding/flow/onboarding-step5-round2.test.tsx`,
`docs/features/01-onboarding.md` (AC-01-24, AC-01-26), `docs/features/03-swipe.md` (AC-03-38), commits `43422f2`,
`3c145ad`, `c0c5775`, `c11495b`.

---

## 68 · 2026-12-27 · Today card recipe back: Tweak it and My version (#254)
Area: product

**Q: What was the situation?**
Recipe on a Today card opened a separate screen, and a changed recipe could not be saved. PR #359 turns the card over
to its recipe, adds Tweak it, and saves a personal "My version".

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A saved recipe is stored data that can outlive the rules it was checked against, so every show has to check it again.
The round-1 safety review found a blocker: the back stayed mounted after turning to the front, so turning it again
showed the recipe held in the browser without asking the server, even after the user had added a dietary rule.

**Q: What options did we weigh, and what did we decide? Why?**
The server saves and shows My version through the same eligibility path and recipe check as the base recipe. For the
blocker, the back is now mounted only while it shows, so each turn starts on loading and asks the server again. The
cost is that unsaved tweaks are dropped on Back to card (coordinator default; the owner can change it).

**Q: What changed? (before → after, with numbers)**
Recipe as a link to another screen → a card flip with Tweak it and My version. Unit tests: 6,041 → 6,053 passed
(8 skipped) across the two review rounds; server tests 1,915 passed; My version DB tests 11 passed; e2e 246 passed
and 1 intermittent failure that this change does not touch (#360). Two review rounds; the safety blocker was fixed
and passed in round 2. No migration.

**Q: How would I describe it in one line?**
Built saved personal recipe versions that are re-checked against the user's dietary rules on every view, after a
review caught a cached view that skipped the check.

**Evidence:** `apps/web/src/server/recipe/my-version.ts`, `apps/web/src/features/recipe/card-flip.tsx`,
`apps/web/src/features/recipe/recipe-back.tsx`, `docs/features/08-ai-features.md` (AC-08-25, AC-08-26),
commits `ffd2a91`, `2ac14fa`, `69d6a74`, `d8d176f`.

---

## 69 · 2026-12-28 · Launch polish: Undo that can fail, safe batch writes, Favourites and a scrolling Swipe card (#358, #356, #309)
Area: product

**Q: What was the situation?**
Before launch, four small gaps were left: a failed Undo on a Today card had no retry (#358), onboarding step 5 inferred
its batch size from the list length and could lose a write to a second tab (#356), My Taste had no way to edit the
three favourites from onboarding (#309), and the Swipe card cut off long descriptions and showed the same text twice.
PR #367 covers all of them, with the Swipe card changes (polish A2) built on a sub-branch and merged in.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
Every Undo and retry writes user state, so a retry must not undo twice, and any card it brings back must pass the
dietary rules again. The batch card list is one row written by several requests, so a plain update could overwrite a
newer list. The round-1 correctness review found that a Not for me Undo whose second write failed was reported as done
by the retry, leaving the dish hidden with no Undo, and that a favourite remove matched only the position, so a race
with another device could delete the wrong dish.

**Q: What options did we weigh, and what did we decide? Why?**
A repeated Undo answers `alreadyUndone` and writes nothing; every restore re-reads eligibility. The batch list is
written with a compare-and-set in app code (retry up to 4 times, then stale) instead of a migration. In round 2 the
retry finishes a half-landed Not for me Undo only when no newer card Not for me exists, and the favourite remove also
matches the dish. On Swipe the owner chose a card body that scrolls vertically, with only horizontal drags answering
(the up and down gestures were dropped; every answer keeps a button) and one shared description chooser. Late in the
PR the owner kept email sign-in on at launch (AC-09-18: off only when the flag is exactly `off`), since she fixed
delivery with her own Gmail SMTP.

**Q: What changed? (before → after, with numbers)**
Unit tests: 6,151 passed at round 1 → 6,225 passed (265 files, 8 skipped) at round 2; DB tests 724 passed with 1
test change request → 732 passed; e2e 72 of 72 affected specs. Two review rounds: correctness and design asked for
changes in round 1 (2 blocking findings each) and passed in round 2; safety passed both rounds. CI first failed on
Linux in a touch-scroll e2e test; the test, not the app, was fixed (`8d87827`, raw touch events, 3 of 3 runs on mac
and on Linux in Docker). 26 screenshots at 390 x 844 went into `docs/design/app/` for the owner's look sign-off. No
migration, no RLS change, no live data step.

**Q: How would I describe it in one line?**
Made retries of user-state writes idempotent and race-safe (compare-and-set batch lists, dish-matched deletes) while
re-checking dietary rules on every restore, and shipped a scrolling Swipe card and a Favourites editor.

**Evidence:** `apps/web/src/server/signals/card-signals.ts`, `apps/web/src/server/swipe/swipe.ts`,
`apps/web/src/server/my-taste/favourites.ts`, `apps/web/src/features/my-taste/favourites-screen.tsx`,
`tests/db/not-for-me-undo-retry.test.ts`, `docs/features/02-today.md` (AC-02-44), `docs/features/01-onboarding.md`
(AC-01-27, AC-01-28), `docs/features/05-my-taste.md` (AC-05-41 to AC-05-43), `docs/features/03-swipe.md` (AC-03-06,
AC-03-40), `docs/features/09-account-privacy.md` (AC-09-18), commits `291a415`, `74bc305`, `5e15fb9`, `8d87827`,
`f2c08dd`; follow-ups #368.

---

## 70 · 2026-12-29 · Making a failing LLM quality signal explain itself (#374)
Area: data engineering, platform

**Q: What was the situation?**
The enrichment call (short dish descriptions and native names from the LLM) logged `invalid` on live. The coordinator
read the live calls of 2026-12-27 to 2026-12-29: 5 uncached calls, all logged `invalid`. `tokens_out` was 219 to 482
against a cap of 1,500, and the calls wrote 10, 8, 5, 4 and 5 cache rows, all with a description except 2
version-note dishes.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The outcome is the worst verdict over all dishes in a call, and it includes the native-name checks, so one dropped
name marked a whole call `invalid`. Failed model text is never stored, so the log did not say which check failed or
how many dishes it affected. A signal that is nearly always red cannot separate a real quality problem from noise.

**Q: What options did we weigh, and what did we decide? Why?**
Store no model text. Log `items`, `items_failed` and `failed_checks` (fixed `<part>.<rule>` codes, first failing check
per part, plus `item.missing` for a dish with no answer) on the event only, so no migration is needed. An echoed
English name is still dropped and counted, but is not a failure. The prompt and cache keys stay unchanged, because a
cache reset spends money and that is the owner's call.

**Q: What changed? (before → after, with numbers)**
Before: one outcome word per call; 5 of 5 live uncached calls `invalid`, with no reason recorded. After: per-check
counts on each uncached enrich event. `src/server/ai` tests: 326 passing and 51 failing before the implementation →
377 of 377 passing after; full unit suite 6,318 passed (8 skipped). One correctness review round, PASS with 2 minor
findings (#378). No live "after" numbers yet: no call logged with the new fields has been read.

**Q: How would I describe it in one line?**
Turned an opaque pass/fail flag on LLM output into per-rule failure counts, without storing any model text or user
data and without a migration.

**Evidence:** `docs/features/08-ai.md` (AC-08-29), `apps/web/src/server/ai/enrich/enrich.ts`,
`apps/web/src/server/ai/enrich/validate.ts`, commits `ed5a877`, `3dcd2fa`, `09fe3cf`, `4582566`, PR #377 (merge
`c230657`); follow-ups #378. The live figures come from read-only count queries on `public.ai_calls` and
`public.ai_cache` (`scripts/live/live_ro_q.py`, 2026-12-29), not a file in this repo.

---

## 71 · 2026-12-29 · A guard on the live scripts that could be hidden from (#366)
Area: platform

**Q: What was the situation?**
The scripts in `scripts/live/` change the live database and run without an approval prompt, so each one first checks
that it is the reviewed copy on `origin/main`. An earlier review (PR #363) found that the check trusted `git status`
and `git diff`, which can be told not to look at a file.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
An edited script could pass the check and then write to live data. Index flags (`skip-worktree`,
`assume-unchanged`), a `core.fsmonitor` hook or stat settings could each hide the edit.

**Q: What options did we weigh, and what did we decide? Why?**
All four scripts now refuse index flags and files that `origin/main` does not have, compare each file's bytes with its
`origin/main` blob, and run git with `--no-replace-objects`, `core.fsmonitor=false` and `core.hooksPath=/dev/null`.
Round 1 of the review found two bypasses (a replace ref, and a hook that moved `origin/main` during the fetch); both
were fixed. Round 2 found one more, which needs writes inside `.git/`. The coordinator accepted it as a residual
risk: anyone who can write there, or run code, can get past any check that lives in the same repository, so checking
the object hashes would add nothing.

**Q: What changed? (before → after, with numbers)**
Live guard tests: 28 failing and 107 passing with the first new tests → 135 passing after the first fix → 167 passing
at the end. Two review rounds. No migration, and no change to live data.

**Q: How would I describe it in one line?**
Hardened the self-check of production database scripts against local git tricks that hide edits, and documented the
limit of what a check inside the repository can promise.

**Evidence:** `scripts/live/`, `pipeline/tests/test_live_guard.py`, `docs/process/hooks.md`, commits `b9e93b4`,
`3d05cfb`, `f427a37`, `44c945b`, `a27d127`, PR #380 (merge `e6f558f`). The test counts come from the issue's handoff
files and the PR text.

---

## 72 · 2026-12-29 · Keeping the owner's "wrong" verdicts in the database (#334)
Area: data engineering

**Q: What was the situation?**
The owner spot-checks drafted dish compositions on sheets and marks rows `ok` or `wrong`. A `wrong` verdict was kept
only in a git-ignored review file.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The decision had no durable record. If the file was lost and a new sheet passed, a dish the owner had rejected could
be approved without a new check. This failed safe at the time, but it had to be closed before dishes can get a
permissive dietary label (#96).

**Q: What options did we weigh, and what did we decide? Why?**
Every marked verdict is now appended to `raw.composition_owner_reviews` (triggers refuse update, delete and truncate;
no grants). A `wrong` for a dish at a draft hash blocks approval in the gate, the sampling, `load` and the dbt switch,
with a new error-severity test. A run refuses when a review file the database knows is missing. A mistaken `wrong`
cannot be retracted in this version: the draft has to change, or a later reviewed migration removes it.

**Q: What changed? (before → after, with numbers)**
Verdict rows in the database: 0 (no table) → 103 live (2026-12-27 sheet: 77 `ok`, 6 `wrong`; 2026-12-27b: 12 `ok`,
8 `wrong`). The 14 `wrong` rows match the AC-11-56 list, and 0 standing approvals sit on a wrong hash. Catalog 2,306
and `relabel_pending` 162 before and after. Live migrations: 49. New tests: 37 failing and 1 passing before the code →
all passing after. Fixture `dbt build`: 570 pass, 4 warnings, 0 errors. Live build: 566 pass, 8 warnings, 0 errors,
after a dry run on a local copy (ICU, Postgres 17) and backups `pr381-20261229T182209Z` and `T182253Z`. One review
round, safety and correctness both PASS. Safety review also found an older gap that this change does not close: a
refused review file's `wrong` rows are ignored by the sheet-wide pass (#384, fix next).

**Q: How would I describe it in one line?**
Moved human review verdicts from a local file into an append-only table that blocks rejected drafts at every step of
the pipeline, and applied it live with the published catalog unchanged.

**Evidence:** `supabase/migrations/20261229100000_composition_owner_reviews.sql`,
`pipeline/src/flavor_pipeline/composition_draft.py`, `pipeline/tests/test_composition_owner_reviews.py`,
`docs/features/11-data-model.md` (AC-11-67 to AC-11-69), PR #381 (merge `beae359`); follow-ups #383 and #384. The
live figures come from the coordinator's run record (2026-12-29), not a file in this repo.

---

## 73 · 2026-12-29 · Safety rules that can only grow, and a second look at what they skip (#335)
Area: data engineering, product

**Q: What was the situation?**
Expansion rules add the ingredients a dish name implies (a wrapper adds wheat flour) to draft compositions. The load
overwrote each stored rule's `adds` with the list in the seed file, although the spec said rules only add ingredients.
Rule exceptions could also keep an ingredient out of a draft without the reviewer seeing it.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
An edit to a config file could silently shrink a safety rule. It failed safe (the changed draft lost its approval and
the dish was hidden), but a new approval could then be given to the shorter list. A dish whose ingredient an exception
had removed could be approved sheet-wide by sampling other rows.

**Q: What options did we weigh, and what did we decide? Why?**
The load now keeps the union of stored and file names; a name leaves only through `retired_adds` in a reviewed PR, and
is logged. No migration: retired names are not stored. A new `removed_by_rule` column shows the reviewer each
kept-out ingredient. Such "removal dishes" are never sampled or approved sheet-wide, and an owner `ok` counts only on
the exact text shown. To keep sheets reviewable, the sheet is capped (`--max-rows`, default 20); dishes left off stay
hidden and are counted as waiting instead of blocking the sheet-wide pass.

**Q: What changed? (before → after, with numbers)**
Review sheet: no size cap (the #373 sheet, built before this change, had 40 rows) → 20 rows by default. Live
2026-12-29: catalog 2,306 and `relabel_pending` 162, both unchanged; `draft_expansion_rules` 48 rows; 89 approvals;
103 verdict rows; 0 catalog dishes with a `wrong` verdict on their current hash. Waiting for a per-dish review: 11
removal dishes and 25 flagged. Live build: 566 pass, 8 warnings, 0 errors, after a dry run on a local copy (ICU,
Postgres 17) and backup `pr386-20261229T190535Z`. One review round, safety and correctness both PASS, plus a separate
safety check of the merge with #334 (6 conflict spots).

**Q: How would I describe it in one line?**
Made a data pipeline's ingredient-expansion rules append-only unless explicitly retired, and routed every dish a rule
kept an ingredient out of to individual human review.

**Evidence:** `pipeline/src/flavor_pipeline/load.py`, `pipeline/src/flavor_pipeline/composition_draft.py`,
`pipeline/tests/test_expansion_rules_load.py`, `docs/features/11-data-model.md` (AC-11-72 to AC-11-77), PR #386 (merge
`e6d4e20`); follow-ups #388. The live figures and the 40-row sheet come from the coordinator's run record
(2026-12-29), not a file in this repo.

---

## 74 · 2026-12-29 · Named wheat now says "not gluten-free", and a live run blocked by its own orphaned session (#327)
Area: data engineering, product

**Q: What was the situation?**
Draft compositions name wheat (noodles, wrappers, breading), but only shellfish, egg and soy turned a named ingredient
into `not_compatible`. A dish listing wheat noodles kept `gluten_free = unknown`.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The data said "we don't know" where it did know. Nobody was at risk, because `unknown` already hides a dish from
gluten-free users, but the status was imprecise. The fix touches the eligibility core, so it had to move rows only in
the strict direction and leave every draft hash (and so every owner approval) unchanged. On the live step, a dropped
connection then left a session on the server holding a table lock.

**Q: What options did we weigh, and what did we decide? Why?**
The wheat phrase list could go in the ingredient lexicon, in SQL, or in a dbt seed. A lexicon exception would also
have suppressed gluten lexicon matches, which loosens safety, and SQL would split the data across code. We chose a
seed, `wheat_evidence.csv`: one term and six exceptions (such as buckwheat and gluten-free wheat starch), no
migration. Only the word `wheat` counts; other gluten grains are a follow-up (#376).

**Q: What changed? (before → after, with numbers)**
- Dry run on a local copy of live (ICU, Postgres 17): 566 pass and 8 warnings on `main`'s build → 569 pass, 8
  warnings, 0 errors. The only changes were `gluten_free` `unknown` → `not_compatible`: 8 catalog rows and 62 draft
  rows. 0 rows more permissive, 0 changes outside `gluten_free`, the set of gluten-only visible dishes unchanged
  (1,168 → 1,168, set difference 0), 0 changed `draft_sha256`. 14 of the 20 sampled flipped dishes are Asian. A first
  attempt failed because the comparison snapshot used a `draft_sha256` column, which a dbt leak check flags.
- Live, run 1 (backup `pr385-20261229T193449Z`): dbt passed, then the connection dropped (SSL EOF) at step 5, before
  publish; public tables unchanged.
- Run 2: `marts.dim_dish` hit the 2-minute statement timeout (122 s against 2.5 s normally). Run 1's orphaned session
  (idle in transaction, through Supavisor) still held a lock on the table, and live had
  `idle_in_transaction_session_timeout = 0`. The session had closed by the time the owner ran the terminate query
  (no row matched); a read-only check found no locks.
- Run 3 (fresh backup `pr385-20261229T204127Z`): 569 pass, 8 warnings, 0 errors. `gluten_free` `not_compatible`
  900 → 908, `unknown` 353 → 345, `compatible` 1,168 unchanged; the dish sets of every other rule and status are
  identical (md5). The new seed table has 1 term and 6 exceptions.

**Q: How would I describe it in one line?**
Tightened a food-safety data rule with proofs that no dish became more visible, and traced a failed production rerun
to a lock held by an orphaned database session.

**Evidence:** `data/seed/dietary/wheat_evidence.csv`, `pipeline/dbt/macros/composition.sql`,
`pipeline/tests/test_wheat_evidence.py`, `docs/features/11-data-model.md` (AC-11-13, AC-11-80 to AC-11-82), PR #385
(merge `379d5e5`); follow-ups #387, #389, #393. The dry-run and live figures come from the coordinator's run record
(2026-12-29), not a file in this repo.

## 75 · 2026-12-29 · A broken review file can no longer make the owner's "wrong" disappear (#384)
Area: data engineering, product

**Q: What was the situation?**
The owner spot-checks drafted dish compositions in review files. The gate refused a file with any malformed row, and a
refused file was then ignored entirely, including its `wrong` verdicts.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
An input check that rejected bad data also dropped a safety signal inside it: another sheet's pass could approve a
dish the owner had rejected. The safety review of PR #381 found the gap, which is older than that PR.

**Q: What options did we weigh, and what did we decide? Why?**
A refused file now stops the sheet-wide pass, and its `wrong` rows still block their dishes (at every hash when the
hash cell is bad). If the file cannot be scanned at all, the run writes no approval of any kind. Accepted files'
per-dish `ok` rows still load, except blocked dishes. Recording the refused rows in the database was not done: it would
have made the broken file's id expected (AC-11-68), so fixing the file would stop every later run. The accepted cost is
that the block lasts only while the file stays in the folder.

**Q: What changed? (before → after, with numbers)**
- Before: a refused file's `wrong` rows blocked nothing. After: they block, and `status` and `sheet` exit 1.
- New tests: 46 failed and 1 passed before the code; the test file then passed 112 of 112 in the correctness review,
  after two test change requests. CI 12 of 12 green.
- Dry run on a local copy of live (Postgres 17, JIT off, ICU en-US): dbt 569 pass, 8 warnings, 0 errors.
- Live (backup `pr392-20261229T205409Z`, no migration): the post-check matches the dry run. Catalog 2,306 and
  `relabel_pending` 162; `gluten_free` `compatible` 1,168, `not_compatible` 908, `unknown` 345; approvals 89; owner
  verdict rows 103; no refused files. Publish replaced 8 app tables (58,906 rows); 0 sessions idle in transaction.

**Q: How would I describe it in one line?**
Made a human-review gate fail closed, so a malformed input file can no longer hide a reviewer's rejection.

**Evidence:** `pipeline/src/flavor_pipeline/composition_draft.py`, `pipeline/tests/test_composition_draft_review.py`,
`docs/features/11-data-model.md` (AC-11-83), PR #392 (merge `a017aab`); follow-up #390. The dry-run, live and CI
figures come from the coordinator's run record (2026-12-29), not a file in this repo.

## 76 · 2026-12-29 · The owner's 33-row review sheet goes live: 25 dishes appear, 8 stay hidden (#373)
Area: data engineering, data quality

**Q: What was the situation?**
The owner had marked a sheet of 33 drafted dish compositions (AC-11-56): 25 `ok`, 8 `wrong`. The sheet is git-ignored,
so loading it changes no tracked file, but the live-run script runs only from an open PR whose required checks are green.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A load of human labels had no code change to ride on. The first attempt used a docs-only PR; CI skips the code jobs for
those, and the live script refused the skipped checks, so nothing was written. The CI test shards had also drifted apart.

**Q: What options did we weigh, and what did we decide? Why?**
Keep the guard as it is and give the PR a real change that cannot alter the build: refreshed pytest shard durations.
PR #395 carried that change and a rule in `docs/process/live-dry-run.md`: cut such a PR from current `main`, and all its
required checks must run.

**Q: What changed? (before → after, with numbers)**
- Shards (6,033 local seconds measured): 1,218 to 1,814 s per shard → about 1,508 s each. CI shard times after the
  change: 12.0, 14.1, 16.0 and 16.5 minutes (estimate 14, limit 30).
- Dry run on a Postgres 17 copy of live: the 33 rows sit under 1 new review id; the 8 `wrong` dishes stay
  `relabel_pending`; 0 approvals on a wrong hash; 25 dishes switched, matching the 25 `ok`. The only status changes were
  `unknown` → `not_compatible` on the newly visible dishes (gluten 18, soy 11, egg 8, shellfish 2).
- Live (backup `pr395-20261229T212404Z`), post-check identical to the dry run: visible dishes 2,306 → 2,331,
  `relabel_pending` 162 → 137, approvals 89 → 114, owner verdict rows 103 → 136. `gluten_free`: `compatible` 1,168,
  `not_compatible` 926, `unknown` 327. dbt: 569 pass, 8 warnings, 0 errors.
- The PR had to merge `main` again because docs were pushed to `main` while it was open. Lesson: hold every push to
  `main`, docs included, while a live vehicle PR is open.
- 4 of the 8 `wrong` rows come from one expansion rule that adds wheat flour for batter although the dish states a
  potato-starch batter. The fix (`retired_adds` and a conditional add, AC-11-73) is planned in the #373 fix round.

**Q: How would I describe it in one line?**
Shipped a batch of human-reviewed food labels to production through a guarded release path, and traced half of the
rejected rows to a single over-broad expansion rule.

**Evidence:** `pipeline/tests/shards.json`, `docs/process/live-dry-run.md`, `docs/features/11-data-model.md`
(AC-11-56, AC-11-73), PR #395 (merge `22f06ff`). The sheet, dry-run, live and CI figures come from the coordinator's
run record (2026-12-29), not a file in this repo.

## 77 · 2026-12-30 · Stricter ingredient evidence for seven dietary rules, and a warn test that live cancelled (#376, #379, #390, #391, #393)
Area: data engineering, data quality

**Q: What was the situation?**
Ingredient evidence set `not_compatible` for shellfish, egg and soy, and for gluten only on the word `wheat`. A dish
naming barley, soy sauce, pork or cheese in its ingredients could stay `unknown`. A refused review file's `wrong` rows
were not recorded, and a dropped live run could leave a session holding locks.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
`unknown` already hid these dishes, so the problem was precision, not exposure, for the statuses. The wider rules must
only move toward stricter, must not mark gluten-free flours, and must not change any draft hash, or the owner's marked
sheet would stop counting. Deleting a refused review file also dropped its rejections.

**Q: What options did we weigh, and what did we decide? Why?**
Compute the new evidence only in the shared derivation, leaving the lexicon, expansion rules and draft grammar alone.
Soy sauce and shoyu count as gluten evidence; tamari and teriyaki do not. One labelled row that contradicted this
(Crispy pata) was corrected in the seed data after confirmation. Refused `wrong` rows go to a new append-only table
and fail closed. Peanut, tree nut and sesame evidence was left for #394.

**Q: What changed? (before → after, with numbers)**
- Gluten evidence list: 7 seed rows → 84. Migrations on live: 49 → 51.
- Published rows changed `unknown` → `not_compatible` from ingredients: gluten 20 (soy sauce 18, grain or flour 2:
  couscous, Wiener schnitzel), dairy 18, fish 23, halal 46, pork 39, vegan 90, vegetarian 85. Draft rows: gluten 37,
  dairy 28, fish 30, halal 49, pork 42, vegan 130, vegetarian 124.
- Proofs on the dry run: 0 rows more permissive; one change outside `unknown` → `not_compatible` (Crispy pata, gluten
  `compatible` → `not_compatible`); 0 draft hashes changed; 0 dishes back to `relabel_pending`; 0 flips through a
  gluten-free flour. Visible counts unchanged except `gluten_free` 1,168 → 1,167.
- Live: migrations at 23:40Z on 2026-12-29, the successful build 00:25 to 00:33Z on 2026-12-30 (backup
  `pr397-20261229T231906Z`). The post-check equals the dry run on all 55 status-count lines: 2,331 visible, 137
  `relabel_pending`, 114 approvals, 136 owner verdicts, 0 refused rows. Live dbt: 570 pass, 8 warnings, 0 errors in
  7 min 2 s, slowest node 24 s.
- The first live attempt (23:42 to 23:51Z) stopped in dbt and published nothing: the new warn test
  `warn_gluten_compatible_with_soy_sauce_match` was cancelled by live's 2-minute `statement_timeout`. It had taken
  139 s on the scratch copy, which had no timeout. A prefilter cut it from 139 s to 0.25 s with identical results
  (180 of 180 matches, 0 and 0 final rows, set difference 0). Lesson: scratch must match live's `statement_timeout`,
  and live runs about 2x slower than scratch.
- The dry run with a 2-minute timeout (`fh_drybb2`): build 1 min 21 s; dbt 570 pass, 8 warnings, 0 errors.
- The first CI run failed on the seed catalog test's pinned label versions (fixed in `4fccf67`). Lesson: run the full
  suite before pushing.
- `idle_in_transaction_session_timeout`: 0 → 5 min. At first `SHOW` still returned 0 through a pooled backend that
  started before the change; the database setting held 5 min, and a backend started at 00:32Z showed it.

**Q: How would I describe it in one line?**
Widened ingredient-based dietary safety checks across seven rules with proofs that no status became more permissive,
and fixed a query that production's timeout cancelled (139 s → 0.25 s, identical results).

**Evidence:** `data/seed/dietary/wheat_evidence.csv`, `pipeline/dbt/macros/composition.sql`,
`pipeline/dbt/tests/dietary/warn_gluten_compatible_with_soy_sauce_match.sql`, `supabase/migrations/20261229200000_composition_refused_wrongs.sql`,
`supabase/migrations/20261229200100_idle_tx_timeout.sql`, `docs/features/11-data-model.md` (AC-11-85 to AC-11-89),
PR #397 (merge `7b698f1`). The dry-run, live and CI figures come from the coordinator's run record, not a file in
this repo.

---

## 78 · 2026-12-29 · Gluten exceptions must be listed in the seed, and four follow-up lists closed (#378, #383, #387, #388, PR #398)
Area: data engineering, platform

**Q: What was the situation?**
The reviews of PRs #377, #381, #385 and #386 had each left a follow-ups issue, and PR #392 had minor findings. A first
new rule said that no gluten lexicon exception may contain a wheat evidence term. By then Batch B (PR #397) had added
`flour` and `couscous` to the evidence terms, so the rule rejected 21 correct gluten-free exceptions such as
`rice flour` and `buckwheat flour`, and the fixtures `dbt build` failed.

**Q: What problems did it raise?**
- *A shield nobody can see:* a lexicon exception can hide an evidence term, and nothing asked whether that was meant.
- *A rule overtaken by another change:* the check and the newer term list could not both hold.
- *Smaller gaps:* the enrich log could disagree with the card the user saw, the load told the owner to restore a
  review file that was present but refused, and a dry run without live's statement timeout had missed a query that
  live cancelled.

**Q: What options did we weigh, and what did we decide? Why?**
Limiting the check to the word `wheat` and exempting listed exceptions were both on the table. The coordinator decided
that an exception containing an evidence term fails the build unless its exact text is an `exception` row of the wheat
seed, so every such shield is a visible, reviewed row. The 21 exceptions were already in the lexicon, so listing them
changes no status. Dry runs now use live's 2-minute `statement_timeout`, and the slowest node stays under half of it.

**Q: What changed? (before → after, with numbers)**
- Wheat evidence seed: 84 → 105 rows (17 `term`, 2 `sauce_term`, 18 `sauce_context`, 68 `exception`; exceptions
  47 → 68, the 21 new rows).
- Statuses and the exception union are identical before and after the 21 rows, tested on the fixtures and on the seed
  catalog. No migration, no live step.
- Full pipeline suite: 2,267 passed, 3 skipped, 0 failed. dbt fixtures build: 575 pass, 4 warnings, 0 errors.
- CI shard times: 12.6, 15.9, 14.2 and 19.6 min. Shard 4 ran 19.6 min against an estimate of about 14, so the
  estimate factor is now up to about 0.78 x the local seconds, not 0.55.
- Review: safety and correctness both PASS in one round, with no blocking finding. Safety found an older gap
  (`wheaten corn flour` gets no gluten evidence), filed as #399.

**Q: How would I describe it in one line?**
Made every exception that could hide gluten evidence an explicit, tested seed row (21 added, 0 status changes).

**Evidence:** `data/seed/dietary/wheat_evidence.csv`, `pipeline/dbt/tests/dietary/assert_gluten_lexicon_exception_no_wheat.sql`,
`pipeline/tests/test_ac84_exception_union_unchanged.py`, `docs/features/11-data-model.md` (AC-11-84),
`docs/process/live-dry-run.md`, PR #398 (merge `ee3d78f`). The suite, CI and estimate figures come from the handoff
files, the CI run and the coordinator, not a file in this repo.

---

## 79 · 2026-12-29 · Dishes that name a nut or sesame now say so, and CI gets a fifth shard (#394, PR #402, PR #401)
Area: data engineering, platform

**Q: What was the situation?**
After Batch B (PR #397), ten dietary rules could turn `unknown` into `not_compatible` from an ingredient, but peanut,
tree nut and sesame could not. A dish listing peanuts was already hidden from those users as `unknown`, so the label
did not say why. The new tests also made the pipeline suite too long for four CI shards.

**Q: What problems did it raise?**
- *False evidence:* `peanut-free` or `no peanuts` must not count as peanuts, and `til` (sesame) must not fire inside
  `lentil` or `tortilla`.
- *Safety of the change:* no dish may become visible to anyone, and no labelled status or draft hash may change.
- *CI headroom:* with #394 the four-shard projection was about 23 min per shard, over the 20 min pre-flight line.
- *Estimating live time:* the dry-run rule assumed live is about 2x slower than the scratch copy.

**Q: What options did we weigh, and what did we decide? Why?**
Free-from phrases could have been lexicon exceptions or their own list. They went into an evidence-only seed, so the
compatible-label check and the recipe checker are not loosened. The change only moves `unknown` to `not_compatible`.
For CI, the coordinator added a fifth shard before merging the new tests.

**Q: What changed? (before → after, with numbers)**
- Live `not_compatible` dishes: peanut 43 → 45, sesame 79 → 91, tree nut 53 → 62: 23 rows, all from `unknown` (for
  example kung pao chicken through peanuts, honey walnut shrimp through walnuts, laksa through candlenut).
- Dishes visible under each of the 13 rules: identical before and after. `dish_dietary` 32,084 rows; 51 migrations
  (none added).
- Free-from seed: 18 phrases (8 peanut, 6 tree nut, 4 sesame), each at least two words.
- Dry run on a copy of live (PG 17.12, jit off, `statement_timeout` 2 min): `flavor-pipeline all` 1 min 17 s,
  574 pass, 8 warnings, 0 errors, slowest node 18.6 s. The coordinator approved it.
- Live run (2026-12-30 03:16-03:24 UTC, from `33a9fee`, backup `pr394-20261230T024116Z`): 574 pass, 8 warnings,
  0 errors; post-check equal to the dry run. dbt took 7 min 12 s; `int_dietary_ingredient_hits` 23.0 s against 6.4 s
  on scratch (about 3.6x), and the live total was about 5.6x scratch, not 2x.
- CI: 4 → 5 shards. The measured estimate is about 0.78 x local seconds / 60. Shard times: 12.8 / 15.7 / 11.1 /
  10.0 / 13.7 min on PR #401 and 15.0 / 14.9 / 11.5 / 8.5 / 9.1 min on PR #402.
- Review of #402: safety and correctness both PASS in one round, with no blocking finding.

**Q: How would I describe it in one line?**
Added allergen evidence for peanut, tree nut and sesame to a live food catalog (23 rows made explicit, 0 change in
what any user can see), with free-from phrases handled as tested data.

**Evidence:** `data/seed/dietary/nut_sesame_evidence.csv`, `pipeline/dbt/macros/composition.sql`,
`pipeline/tests/test_nut_sesame_evidence.py`, `docs/features/11-data-model.md` (AC-11-90 to AC-11-92),
`.github/workflows/ci.yml`, PR #401 (merge `fbe54dd`), PR #402 (merge `7880377`). Live, dry-run and CI timing figures
come from the coordinator's run record and the PR text, not a file in this repo.

---

## 80 · 2026-12-30 · A required ingredient now overrides "ask to leave it out", and wheaten counts as gluten (#399, PR #403)
Area: data engineering, platform

**Q: What was the situation?**
The reviews of PR #398 and PR #402 left three gaps. `wheaten corn flour` (a wheat starch) got no gluten evidence. The
gluten exception check read `term` rows only, not the soy sauce terms. A dish labelled `omit_on_request` kept that
label even when a required ingredient broke the rule.

**Q: What problems did it raise?**
- *Label against evidence:* a required ingredient cannot be left out on request, but derivation only filled `unknown`.
- *Safety of the change:* no dish may become visible to anyone, and no draft hash may change.
- *Over-matching:* a substitute such as `vegan fish sauce` counts as evidence, which can hide a suitable dish.

**Q: What options did we weigh, and what did we decide? Why?**
The new behaviour could cover only the rules where `omit_on_request` is already hidden, or all 13. The coordinator
chose all 13, because the change only hides dishes, and replaced an owner gate with its own check of every Vegetarian,
Vegan and No pork flip. There is no cascade to dependent rules: the prerequisite gate fails the build instead. Any
non-optional item counts, in any phase.

**Q: What changed? (before → after, with numbers)**
- One live row changed: the Thai suki reference dish (`SEA-TH-038/ref`), fish rule, `omit_on_request` ->
  `not_compatible`, because of the required item "mixed meats, seafood, glass noodles and napa cabbage".
- Fish rule: `omit_on_request` 23 -> 22, `not_compatible` 571 -> 572. `compatible` counts and the dishes visible
  under each rule are unchanged. 0 `wheaten` flips and 0 Vegetarian, Vegan or No pork flips.
- Lexicon 1.1.0 -> 1.2.0 (`numbing_level_version` text follows it; numbing values unchanged). `dish_dietary` 32,084
  rows; 51 migrations (none added).
- Dry run on a copy of live (PG 17.12, jit off, `statement_timeout` 2 min), `main` then the PR: 574 pass, 8 warnings,
  0 errors, 82 s, proofs at 0.
- Live run (2026-12-30 04:59-05:07 UTC, from `5a7437c`, backup `pr399-20261230T043651Z`): 574 pass, 8 warnings,
  0 errors; post-check equal to the dry run. dbt took 7 min 56 s; the slowest node, `int_dietary_ingredient_hits`,
  24.2 s.
- CI shard times: 14.4, 17.4, 10.3, 10.1 and 11.2 min.
- Review: safety and correctness both PASS in one round, with no blocking finding.

**Q: How would I describe it in one line?**
Made ingredient evidence override a contradicted "can be omitted" label across 13 dietary rules in a live catalog (1
row corrected, nothing newly visible to any user).

**Evidence:** `pipeline/dbt/macros/composition.sql`, `data/seed/dietary/wheat_evidence.csv`,
`data/seed/ingredient_lexicon.json`, `pipeline/tests/test_omit_on_request_evidence.py`,
`docs/features/11-data-model.md` (AC-11-84, AC-11-93 to AC-11-95), PR #403 (merge `c795339`). Live, dry-run and CI
timing figures come from the coordinator's run record, not a file in this repo.

## 81 · 2026-12-30 · The owner's eight rejected rows are fixed, and a later "wrong" now voids an older approval (#373, PR #405)
Area: data engineering, data quality

**Q: What was the situation?**
The owner had marked 8 of 33 drafted compositions `wrong` (rows 7, 8, 9, 11, 13, 14, 22 and 29; entry 76). Those
dishes stayed `relabel_pending`, hidden from every user. The causes were in the drafting rules and in one delivered
dish name, not in single rows.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The batter rule added wheat flour to batters stated as potato starch, a roux, a demi-glace and crispy fried onions
added none, and "teriyaki" in a delivered name added soy. Review then found that restoring an earlier draft could
bring back an older approval, although the owner had rejected the dish since.

**Q: What options did we weigh, and what did we decide? Why?**
- Rules 1.3.0: `batter` and `battered` no longer add wheat flour when the batter names potato starch, sweet potato
  starch, rice flour or cornstarch; `roux`, `demi glace` and crispy fried onion add it.
- Relabel corrections 1.1.0 renames EA-JP-N001/ref to "Salmon shioyaki" (owner Q2). Bibim naengmyeon keeps wheat
  (owner Q1) and goes on the next sheet again.
- New "Later wrong" rule (AC-11-67): an approval is void when a later `wrong` verdict exists for the dish. It also
  hid two dishes that were visible, Tantanmen and Melanzane; the coordinator default (a) was to accept that.

**Q: What changed? (before → after, with numbers)**
- `relabel_pending`: 137 → 139. Visible catalog: 2,331 → 2,329.
- The 2,329 dishes that stayed are byte-identical (one combined md5, before equals after).
- Visible dishes per rule: unchanged for all 12 rules. Approvals 114 and owner reviews 136: unchanged.
- Live 2026-12-30 16:46Z (backup `pr373-20261230T163459Z`), after a dry run on a copy of live. dbt: 584 pass,
  8 warnings, 0 errors.
- Review: safety CHANGES in round 1, PASS in round 2; correctness PASS.

**Q: How would I describe it in one line?**
Turned a reviewer's rejected rows into corrected drafting rules and a fail-closed approval rule in a live food
catalog, with every other published dish proven byte-identical.

**Evidence:** `data/seed/draft_expansion_rules.json`, `data/seed/relabel_corrections.json`,
`docs/features/11-data-model.md` (AC-11-67, AC-11-96 to AC-11-101), PR #405 (merge `ce9ed76`). Owner verdicts, live
and dry-run figures come from the coordinator's run record, not a file in this repo.

## 82 · 2026-12-30 · The review sheet no longer treats a voided approval as approved (#409, PR #413)
Area: data engineering, data quality

**Q: What was the situation?**
PR #405 hid Tantanmen and Melanzane under the "Later wrong" rule (entry 81). The next review sheet did not list
them, because it still counted an `ok` from a review file on their current draft as approved. They would have
stayed hidden with no sheet to re-check them.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The sheet and the approval gate share one grouping function. The safety review showed by experiment that on the old
code the next passing sheet would have written a fresh sheet-wide approval for such a dish and made it visible
again, without the owner looking at it. The first version of the fix closed that path, but the acceptance criterion
said the gate was unchanged and no test ran the gate.

**Q: What options did we weigh, and what did we decide? Why?**
Coordinator default (a), strict direction: a dish whose loaded approval is voided goes on the next sheet as
`wrong_fixed`, is a required row, and can return only through a per-dish `ok` marked after the `wrong` (AC-11-102).
Letting the gate ignore the voided set was not recommended: it would let a rejected dish return by sampling.

**Q: What changed? (before → after, with numbers)**
- Voided dishes on the next sheet: 0 of 2 → 2 of 2. The 20-row sheet was replaced, before the owner started, by a
  22-row superset (the same 20 rows plus the two dishes).
- Tests: 18 for #409, including end-to-end gate tests; 12 of them fail on the old code.
- Review: safety CHANGES and correctness CHANGES in round 1, both PASS in round 2.
- Merged 2026-12-30 17:47Z. No live step, no migration.

**Q: How would I describe it in one line?**
Closed a path that would have silently re-approved rejected items through sample-based approval, and pinned it with
end-to-end gate tests.

**Evidence:** `docs/features/11-data-model.md` (AC-11-102), `pipeline/tests/test_composition_draft_review.py`,
PR #413 (merge `c87b039`), follow-ups #416 and #417. Review results and the sheet sizes come from the handoff files
and the coordinator's run record, not a file in this repo.

## 83 · 2026-12-30 · An ingredient exception can no longer reach across a comma (#410, PR #415)
Area: data engineering, data quality

**Q: What was the situation?**
The noodle rule adds wheat, with an exception for "kelp noodle". Taiwanese hot lu wei lists "tofu, kelp, noodles,
blood cake". Punctuation was removed before matching, so the exception matched across the comma and kept wheat out
of the draft.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
An exception removes an ingredient, so a false match fails open. The same matching exists twice, in SQL (dbt
drafts) and in Python (label check), and both had to change in the same way.

**Q: What options did we weigh, and what did we decide? Why?**
Split every text an expansion rule reads into list items (at punctuation other than hyphen and apostrophe, and at
and / or / with / plus). An exception applies only inside one item; trigger matching is unchanged (AC-11-103). Fail
closed: a doubtful exception does not apply. The lexicon's own exceptions were left for a separate issue (#412) so
that the two dry runs stay readable; a read-only measurement found 0 exposed catalog rows (6 spanning cases, all
`not_compatible` through other evidence).

**Q: What changed? (before → after, with numbers)**
- Drafts changed: exactly 1, EA-CN-N007/ref gains wheat (still `relabel_pending`). Draft status changes per rule: 0.
  Permissive draft rows: 0.
- Catalog: 2,329 → 2,329 dishes, per-dish md5 identical; visible dishes per rule unchanged for all 12 rules.
- dbt: 584 pass, 8 warnings, 0 errors. `int_composition_draft` in the dry run: 2.79 s → 3.88 s (the implementer's
  earlier preview on another copy measured 3.88 → 3.89 s).
- Live 2026-12-30 18:07–18:14Z after a dry run on a fresh copy of live; the live post-check was identical to it.
- Tests: 118 new, 64 of them failed before the fix. Review: safety PASS and correctness PASS in one round.

**Q: How would I describe it in one line?**
Fixed a fail-open text-matching bug in an allergen pipeline, identically in SQL and Python, and proved on a copy of
live that exactly one record changed.

**Evidence:** `docs/features/11-data-model.md` (AC-11-103), `pipeline/tests/test_composition_draft_410.py`,
`pipeline/dbt/macros/composition.sql`, PR #415 (merge `17a0e25`), follow-up #418. Dry-run, live and measurement
figures come from the coordinator's run record and the handoff files, not a file in this repo.

## 84 · 2026-12-30 · The approval gate no longer trusts a file when the database is out of reach (#417, PR #419)
Area: data engineering, data quality

**Q: What was the situation?**
Without a database URL, or when the draft read failed, the composition gate decided from `drafts.csv`. That file
does not know which approvals are voided or which `wrong` verdicts are recorded in the database (the gap the PR #413
safety review reported).

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A fallback data source held less state than the primary one, so it failed open: a passing sheet could write a fresh
sheet-wide approval for a dish whose approval had been voided.

**Q: What options did we weigh, and what did we decide? Why?**
Coordinator default (fail closed, the narrower option): without the database state, write no sheet-wide approval and
no per-dish approval for a dish with a `wrong` on any draft hash; keep the other per-dish `ok` rows and record the
verdicts. Refusing to run without a database at all was left out. The safety review then noted that the other per-dish
`ok` rows could still be stale on flags and removals; that became #420 (entry 85), which replaced this rule.

**Q: What changed? (before → after, with numbers)**
- Without the database state: sheet-wide approvals written → none; per-dish approval of a dish with an older `wrong`
  → blocked.
- Tests: 16 new, 12 of them failed before the fix (the other 4 guard against over-blocking and the database path);
  all pass after. One older control test was updated to the new rule.
- Review: safety PASS and correctness PASS in one round.
- Merged 2026-12-30 18:54Z. No migration, no live step.

**Q: How would I describe it in one line?**
Made an approval gate fail closed when its source of truth is unreachable, test first.

**Evidence:** `pipeline/tests/test_composition_draft_417.py` (as of merge `2c14708`; rewritten by #420), PR #419,
issues #417 and #420. Test and review results come from the handoff files, not a file in this repo.

## 85 · 2026-12-30 · Without the database state the gate now approves nothing (#420, PR #423)
Area: data engineering, data quality

**Q: What was the situation?**
After PR #419 the gate could still write per-dish approvals from `drafts.csv`. That file can be out of date on flags
and removals while a dish's draft hash stays the same.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
Blocking the known stale cases one at a time leaves the class open: any approval from a cached snapshot can be stale.
A run that had a database URL but lost the connection also went on quietly. And stopping on every failed read would
block a fresh database, or a PR that adds a column which only its own `dbt build` creates.

**Q: What options did we weigh, and what did we decide? Why?**
Close the whole class: without the database state, write no approval row of either kind, status `database_required`;
verdict and refused-wrong rows are still staged (AC-11-104). Having dbt re-check flags at switch time was the
alternative and was not taken. With a database URL, a failed draft read stops the run before publish. The one
exception is a draft model or draft-model column that is not built yet: status `draft_not_built`, nothing approved,
the run goes on, and the line naming the relation is reported. Dry runs now build `main`'s models with `dbt build`
first, so the PR's gate sees the real state.

**Q: What changed? (before → after, with numbers)**
- Approval rows without the database state: sheet-wide none but per-dish still written → none of either kind.
- Rewritten test file: 31 of 34 tests failed before the fix (3 were guards), 34 of 34 pass after.
- Round 2 (`status` now reads `DATABASE_URL` and `.env`; the `draft_not_built` case): 7 round-2 tests failed before
  the second fix and pass after it.
- Local results after round 2: review file 141 passed, gate file 68 passed, five other test files 208 passed.
- Review: correctness CHANGES then PASS; safety PASS in both rounds.
- Merged 2026-12-30 20:32Z. No migration, no live step; the change takes effect on the next live run.

**Q: How would I describe it in one line?**
Replaced a patched file fallback in a safety gate with one rule (no database state, no approvals), with a narrow and
reported exception for not-yet-built models.

**Evidence:** `docs/features/11-data-model.md` (AC-11-104), `pipeline/tests/test_composition_draft_417.py`,
`pipeline/tests/test_composition_draft_gate.py`, `docs/process/live-dry-run.md`, PR #423 (merge `30aac0e`),
follow-ups #425. Test and review results come from the handoff files and the PR text, not a file in this repo.

## 86 · 2026-12-30 · The norm guard now lists what is allowed, not what is forbidden (#418, PR #426)
Area: data engineering, data quality

**Q: What was the situation?**
The pipeline matches dietary terms twice: in Python (`norm`) and in SQL (`lexicon_norm`). The two read some characters
differently, such as unusual spaces in a list of ingredients. PR #426 made both decide list separators from one
generated Unicode table, and added a publish gate for stored texts the two sides could read differently.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The gate started as a list of forbidden characters, and the safety review found gaps in that list three times: it
checked only one direction (one side joins, the other splits), it tested each character only between two letters (not
next to a space or at the start or end of a text), and it missed lookalike letters that change a word's letters
without changing where it breaks. A letter class that follows the database's Unicode tables was a second risk: an
older database could split words where Python did not.

**Q: What options did we weigh, and what did we decide? Why?**
Widening the forbidden list again was the reviewer's suggested fix. We turned it into an allow-set instead: a guarded
text must be NFC and hold only printable ASCII plus 488 Latin letters (U+00C0-024F and U+1E00-1EFF whose NFD is one
ASCII letter plus marks, where Python and SQL agree in all five tested positions). Everything else is refused, and the
data-quality report names the dish, field, code point and position. A test also fails the build if the database does
not know a letter Python knows, and CI's Postgres now starts with ICU `en-US`, as live does.

**Q: What changed? (before → after, with numbers)**
- Separator handling: SQL and Python split unusual spaces differently → one generated class, with every code point
  compared in tests.
- Guard: a deny-list that the review broke three times → an allow-set. The safety re-check compared about 9.9 million
  texts built from the allowed characters and found 0 Python/SQL differences.
- Guard test file at the last fix: 196 failed and 132 passed before it, 328 passed after it.
- Dry run on a copy of live: 588 PASS, 8 WARN, 0 ERROR.
- Live run, post-check equal to the dry run: `relabel_pending` dishes 139 → 120, approvals 114 → 133, owner review
  rows 136 → 158; catalog 2,348 dishes; visible dishes per dietary rule unchanged; 0 dishes that were already in the
  catalog changed.
- Merged and live 2026-12-30 (merge `18fa9f5`). No migration.

**Q: How would I describe it in one line?**
Replaced a repeatedly bypassed character deny-list with a generated allow-set publish gate, checked for SQL/Python
agreement on about 9.9 million texts with 0 differences.

**Evidence:** `docs/features/11-data-model.md` (AC-11-103), `pipeline/src/flavor_pipeline/unicode_classes.py`,
`pipeline/tests/test_norm_guard_418.py`, `pipeline/tests/test_composition_draft_418.py`, PR #426. Review results come
from the handoff files; dry-run and live numbers come from the coordinator's live-run report, not a file in this repo.

## 87 · 2026-12-30 · A wrong ingredient is removed by a recorded, per-dish correction (#428, PR #434)
Area: data engineering, data quality

**Q: What was the situation?**
The owner marked a hot pot draft `wrong`: its dipping sauce named oyster sauce, which the dish should not have. The
phrase came from the delivered relabel text itself (an LLM relabeller's output), not from any of our rules.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
Delivered data had no correction path for one ingredient: editing the raw row would lose what was delivered, and no
rule could remove a phrase. A correction that can reword text could also quietly loosen a dietary status.

**Q: What options did we weigh, and what did we decide? Why?**
We added a dbt seed, `relabel_ingredient_removals.csv`, one row per decided removal (dish, tier, exact item, phrase,
corrected item, who, when, why). Raw stays unchanged and the removal is applied in staging. Error tests stop the build
on a row that does more than cut the phrase. The dish gets a new draft hash and stays hidden until the owner gives a
per-dish `ok` (AC-11-112).

**Q: What changed? (before → after, with numbers)**
- Oyster sauce in the dish's accent dip: present → removed (1 removal row).
- On the test fixture, only that dish's `shellfish_free` draft status moves `not_compatible` → `unknown`; the other 12
  statuses are unchanged, and no catalog dish changes.
- New tests: 46 failed and 9 passed before the code; the file passed 52 tests at review.
- Merged 2026-12-30 (merge `04310da`), live the same day, no migration. The first `live_run.py` call refused: the
  branch did not contain `origin/main` after a docs push. Merging `main` into the branch fixed it, and `CLAUDE.md` now
  says not to push docs to `main` while a live-run PR waits (the rule reached `main` with PR #432).

**Q: How would I describe it in one line?**
Added an auditable, build-enforced way to remove one wrong ingredient from delivered data without editing raw.

**Evidence:** `docs/features/11-data-model.md` (AC-11-112), `data/seed/dietary/relabel_ingredient_removals.csv`,
`pipeline/tests/test_ingredient_removals.py`, PR #434. Test and review results come from the handoff files; the live
run comes from the coordinator's report, not a file in this repo.

## 88 · 2026-12-31 · An ingredient exception or "free from" phrase works only inside its own list item (#412, PR #433)
Area: data engineering, data quality

**Q: What was the situation?**
An exception such as `oyster mushroom` stops `oyster` from counting as shellfish. After the matching ignored
punctuation, an exception could span two list items, so "Oyster, mushroom stir fry" lost its shellfish evidence.
A read-only measurement had found 0 exposed catalog rows (6 spanning cases, all blocked by other evidence).

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The same matching runs in three languages (Python, dbt SQL and TypeScript in the recipe checker), so one rule had to
give the same answer in all three. The first safety review found they did not: a lone surrogate character split a list
item in Python but not in TypeScript, letting an exception shield across it there.

**Q: What options did we weigh, and what did we decide? Why?**
Exceptions and free-from phrases now apply only within one list item, using the list-item definition of AC-11-103
(AC-11-105). The TypeScript split reads a table generated from the Python classes instead of JavaScript's own Unicode
classes. We also held back pending dishes whose names fail the text guard from the sheet-wide approval (AC-11-106).

**Q: What changed? (before → after, with numbers)**
- Lexicon 1.2.0 → 1.3.0; only matching rule 3 changed.
- New Python list-item tests: 233 failed and 146 passed before the code; 383 passed after it.
- The list split was being recomputed for every word run. Computing it once per text, only where needed, took
  `int_dietary_derived` from 10.79 s to 0.91 s on a copy of live. On the seed catalog,
  `int_dietary_ingredient_hits` went 6.39 s (main) → 23.05 s (first version) → 8.63 s, with identical output rows
  (17,570 and 29,081 in the two compared tables).
- Merged and live 2026-12-31 (merge `e18e8c6`) with 0 catalog changes. No migration.

**Q: How would I describe it in one line?**
Scoped dietary-term exceptions to one list item across Python, SQL and TypeScript, and cut a slow model from 10.79 s
to 0.91 s without changing its output.

**Evidence:** `docs/features/11-data-model.md` (AC-11-105, AC-11-106), `pipeline/tests/test_lexicon_list_items_412.py`,
`apps/web/src/engine/lexicon/list-items.test.ts`, PR #433. Test, review and seed-catalog timing results come from the
handoff files; the live-copy timing and live result come from the coordinator's report, not a file in this repo.

## 89 · 2026-12-31 · Removals may only cut one run, and CI now runs with JIT off like live (#435, PR #437)
Area: data engineering, platform

**Q: What was the situation?**
The check on ingredient removals (entry 87) compared normalised words, so a corrected item could also change
punctuation. Dropping a comma can merge two list items and stretch an exception across them. Separately, CI's pipeline
jobs began to run into their 30-minute limit.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
A validation that runs on normalised text cannot see the change it is meant to forbid. In CI, the test database ran
with Postgres JIT on while live runs with it off, so CI measured a slower engine than the one we ship to.

**Q: What options did we weigh, and what did we decide? Why?**
Two checks were added: the corrected item must equal the item with exactly one run cut out, compared code point by
code point, and the cut must not merge or split list items (AC-11-112 (5), (6)). The staging macro and the error test
were written separately and must agree. For CI, we set `PGOPTIONS "-c jit=off"` on the three pipeline jobs, matching
live, and left the shard and per-node time limits unchanged.

**Q: What changed? (before → after, with numbers)**
- New invalid cases: 8 failed (the row was applied) and 59 tests passed before the code; 67 passed after it.
- The safety review ran 30 adversarial rows: the macro and the error test agreed on every one.
- Fixture `dbt build` on Postgres 15: 53 s with JIT on → 10 s with JIT off. Five shards had hit the 30-minute limit;
  after the change the six shards took about 8 to 13 minutes.
- Dry run on a copy of live: 609 PASS, 8 WARN, 0 ERROR; 0 changes. Merged 2026-12-31 (merge `7a798f8`); no live step.
  The next live run (entry 90) was the first to enforce the two checks, and they passed.

**Q: How would I describe it in one line?**
Closed a text-rewrite gap with two independently written byte-level checks, and fixed CI timeouts by matching the
production database's JIT setting (53 s → 10 s build).

**Evidence:** `docs/features/11-data-model.md` (AC-11-112), `pipeline/tests/test_ingredient_removals.py`,
`.github/workflows/ci.yml`, PR #437. Test and review results come from the handoff files; dry-run numbers and CI
timings come from the PR text, the CI run and the coordinator's report, not a file in this repo.

## 90 · 2026-12-31 · Claude-drafted dietary labels, gated by two passes and an owner spot check (#431, PR #432)
Area: data science, data engineering

**Q: What was the situation?**
Dishes added by the relabel had many dietary rules still `unknown`, so they were hidden from anyone with those rules.
The earlier plan was to label with a paid API model.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
An LLM label can make a dish visible to someone it could harm, so labels need provenance, a tie to the exact input the
labeller saw, a measured error bound and a way to remove them. An approval must not carry over to rows nobody sampled.

**Q: What options did we weigh, and what did we decide? Why?**
Owner decision: Claude drafts the labels, with no API call or spend. A dish is `compatible` for a rule only if two
independent passes agree and both name evidence, and the owner spot-checks 10 `compatible` rows per rule. One `wrong`
blocks that rule's batch (AC-11-107 to AC-11-111). Each label stores a hash of its input, computed by one Python
function, and the loader refuses a whole delivery on a mismatch. The first safety review found that a second delivery
under the same label version could inherit an earlier approval; the loader now refuses that.

**Q: What changed? (before → after, with numbers)**
- Live migrations 51 → 52 (`20261230100000`, table `raw.dietary_claude_labels`). Merged and live 2026-12-31 (merge
  `9fcfef9`); live `dbt build` 632 PASS, 8 WARN, 0 ERROR, and the post-check equalled the dry run.
- Labels published: 0 → 0. This step built the path only; visible dishes per rule are unchanged.
- Waiting to be labelled: 231 input dishes (111 of them already switched into the catalog), 1,960 rule rows.
- Catalog stayed at 2,348 dishes with 120 pending, 133 approvals and 158 owner review rows.
- CI shards on the merged head took 9.8 to 22.9 minutes, against an estimate of 10 to 16. Each test worker was
  building its own copy of the module databases; `--dist loadgroup` with an `xdist_group` per Claude label module
  builds them once per shard. Lesson: estimate a new database-heavy test file under the CI worker count, not from its
  serial time.

**Q: How would I describe it in one line?**
Built an LLM labelling path for safety data with double labelling, a human spot check with a stated error bound, input
hashing and fail-closed loading, shipped to production with 0 unreviewed labels applied.

**Evidence:** `docs/features/11-data-model.md` (AC-11-107 to AC-11-111),
`supabase/migrations/20261230100000_dietary_claude_labels.sql`, `data/seed/dietary/claude_label_evidence.csv`,
`pipeline/tests/test_claude_labels_gate.py`, PR #432. Review results come from the handoff files; live numbers come
from the PR's live comment and the CI run, not a file in this repo.

## 91 · 2026-12-31 · The Claude label gate stops on a `wrong` it cannot record (#436, PR #438)
Area: data engineering

**Q: What was the situation?**
The second safety review of #431 found two gaps in the label path. A spot-check row marked `wrong` could be lost if
its dish id or label version was blank or its rule unknown, and a retired `label_version` with no stored labels left
could be used again and bring its old approval back. Neither approved anything on a realistic path.

**Q: What problems did it raise?** (from a data-engineering / data-science point of view)
The `wrong` is the human signal that revokes a batch. A review file is edited by hand, so a parser that silently skips
what it does not understand can lose that signal and leave wrong `compatible` labels approved.

**Q: What options did we weigh, and what did we decide? Why?**
Stricter only (coordinator default): a `wrong` the gate cannot store stops the run and approves no batch, and the
loader refuses a retired version (AC-11-110, AC-11-108). The first version listed the known damage cases and required
a column named exactly `verdict`. Safety review showed that a header `Verdict`, comma-space separators or a blank line
before the header still hid a `wrong`; the next fix missed a deleted header, where the first `wrong` row became the
header. The rule now scans every record, header included, for any cell that normalises to `wrong`. Accepting header
variants as valid was rejected, because such a file could then approve a batch.

**Q: What changed? (before → after, with numbers)**
- An unrecordable `wrong`: run exit 0 → exit 1, 0 batches approved, `all` stops before migrate, with or without a
  database; every gate run prints the count, including 0.
- A retired `label_version` delivered again: accepted (39 rows written in the test before the fix) → refused.
- New tests: 38 in the first round (36 failed before the fix), then 11, then 3. The two label test files: 132 passed
  in 230 s locally.
- Safety review: 2 blocking findings in two rounds, both fixed; PASS on the last delta. Correctness PASS.
- CI pipeline shards took about 11 to 17 minutes.
- No migration and no live step (`raw.dietary_claude_labels` is empty on live).

**Q: How would I describe it in one line?**
Made a human-review safety gate fail closed on damaged input, so a revocation typed into a broken spreadsheet stops
the pipeline instead of disappearing.

**Evidence:** `docs/features/11-data-model.md` (AC-11-108, AC-11-110), `pipeline/src/flavor_pipeline/label/claude.py`,
`pipeline/tests/test_claude_labels_gate.py`, `pipeline/tests/test_claude_labels_load.py`, PR #438. Test and review
results come from the handoff files; CI timings come from the CI run, not a file in this repo.
