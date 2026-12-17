# Flavor Hunter

A mobile-first web app that learns your taste and answers "what should I eat?" with a few main dishes:
to cook at home or eat out, always with a taste of home, each with a plain-language reason.

**Status:** rebuild in progress (December 2026). Product requirements are being written; there is no app to run yet.

| Where | What |
|---|---|
| [`docs/plans/2026-12-17-master-plan.md`](docs/plans/2026-12-17-master-plan.md) | Rebuild plan (Chinese) |
| [`docs/build-log.md`](docs/build-log.md) | What was built and decided, as Q&A, with before/after numbers |
| [`docs/decisions.md`](docs/decisions.md) | Decision log |
| [`docs/research/`](docs/research/) | Data and model research |
| [`CLAUDE.md`](CLAUDE.md) | Stack, rules and workflow for contributors and Claude Code |

Layout: `apps/web` (Next.js) · `pipeline` (Python, dbt, Dagster) · `analysis` · `supabase/migrations` · `data` · `docs`.

External data is not stored in this repo; see `data/external/*/SOURCE.md` for each source and its licence.
