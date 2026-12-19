# Sprint 1 retro · Foundations

Closed by issue #22. Planned for the week of 2026-12-21; all work was merged on 2026-12-17 and 2026-12-18.
Sources: [`sprint-plan.md`](sprint-plan.md) (goal and exit criteria), the merged PR descriptions, and
[`../build-log.md`](../build-log.md) entries 09–15.

## Goal

Design spec written and confirmed, Supabase project live, the shared eligibility function exists, and the catalog's
derived data (lexicon, matches, dietary derivations, numbing, places) is built in dbt.

## Exit criteria

| Criterion | Result | Evidence |
|---|---|---|
| DESIGN.md reviewed by the owner and merged; Picks Refreshed option A and Tailwind `@theme` tokens specified | Met | PR #9 (closes #10) |
| Supabase project exists; keys in Vercel and GitHub; preview deploy reads its URL | Met | #11 (owner task, closed 2026-12-18); hidden `/api/health` route from PR #125 for the preview check |
| Local Supabase stack runs in dev and CI | Met | PR #133: 4/4 migrations applied from clean, CI web job starts the stack |
| `eligible()` passes its status tests; ingredient lexicon versioned and tested | Met | PR #120 (121 tests, 0 violations); PR #122 (lexicon 1.0.0, 84 tests), 1.1.0 in PR #131 |
| dbt builds `int_dish_external_matches`, `int_dietary_derived`, `int_dish_derived_attributes`, `dim_place`, `region_priors` on fixtures in CI | Met | PRs #126, #127, #124, #121; dbt PASS=194 at sprint end (PR #131) |
| LLM self-consistency results written up with α and CIs | Met | PR #135, `docs/research/2026-12-18-llm-self-consistency.md`: 15 pass, 2 coarse only, 0 fail |

## What shipped

| Issue | What | PR |
|---|---|---|
| #10 | DESIGN.md v3, tokens, token check | #9 |
| #11 | Supabase project and keys (owner) | no PR |
| #12 | Supabase clients, env validation, server-only guard, CI secret scan | #125 |
| #13 | Local Supabase stack for development and CI, seeded test users | #133 |
| #14 | Versioned ingredient lexicon | #122 |
| #15 | External dish matching with tiers, Wikidata native-name candidates | #126 |
| #16 | Derived dietary statuses (shellfish, egg, soy; implied; legacy fish) | #127 |
| #17 | Numbing level and empty practicality fields | #124 |
| #18 | Place marts and region priors | #121 |
| #19 | First live `--refresh` run and manifest comparison | #123 |
| #20 | Shared eligibility function | #120 |
| #21 | LLM self-consistency study (DeepSeek) | #135 |
| #128 (added) | Relabel 12 contradicting dietary labels; contradictions fail the build | #131 |
| — | Owner decisions on place marks, cuisine regions, lexicon rules (docs) | #130 |
| — | LLM provider switched to DeepSeek (docs) | #132 |
| #22 | This close | branch `docs/60-sprint-close-1-3` |

## What slipped, and why

- **Nothing planned slipped.** One issue was added: #128, after #14 and #16 found 12 catalog labels that said
  `compatible` although a required ingredient breaks the rule. It was fixed in the same sprint and the build now
  fails on any such contradiction.
- **The first live refresh failed** (#19): two large Wikidata queries were cut off under load, raw hashes were not
  stable and one failed group blocked all staging. The fix was planned for Sprint 2 (#129, PR #140) and `--refresh`
  was not run on the main checkout until then.
- **The LLM study used a new prompt.** The prompt that produced the catalog labels was lost, so the study certifies
  the next labelling run, not the existing values (mean drift from the catalog 0.05–0.16).
- **Sprint-close docs waited.** By the parallel-sprint rule no feature PR edited `decisions.md`, `build-log.md` or
  `known-issues.md`; the notes sat in PR descriptions until this close (three sprints at once).

## What to change

- Keep the "Notes for sprint close" section in every PR: it made this close possible without re-reading code.
- Close each sprint when it ends, not three at once: decisions and known issues are easier to check while fresh.
- Migration timestamps were picked by hand to avoid clashes (#14 used `20261217121400`, #15 `20261217150000`).
  This became a CI check in Sprint 2 (PR #155); see the Sprint 2 retro.
- One local Supabase stack per machine (fixed ports): parallel agents had to take turns. This became a lock in
  Sprint 2.
