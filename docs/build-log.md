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
