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
