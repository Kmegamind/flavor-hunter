# Terminal Claude Code kickoff prompt (copy the whole section below and paste it in)

> Translated from the Chinese original, 2026-12-17.

---

Hello, this is the Flavor Hunter rebuild project. I am the product owner and **have no full-stack experience**: explain every step to me in plain language, move in small steps, and stop to ask me before any irreversible action (pushing to GitHub, changing the production database, deleting anything, rotating keys).

**Read these first, and do not write any code until you have finished reading:**
1. `docs/plans/2026-12-17-master-plan.md`: the master plan, covering the tech stack, goals and non-goals, the session split and open decisions. It is the highest authority for this rebuild.
2. `docs/research/2026-12-17-worldcuisines-overlap.md`: the conclusions of the external data check (our own catalog is the master data; WorldCuisines and Wikidata are reference sources).
3. The old material is in `../_backup_2026-12-17/`; read the backup README there (`README_*.md`) first. The old `pkg/CLAUDE.md`, `design.md`, `hw2/PRD_Draft.md`, `hw2/User_Stories_MoSCoW.md`, `hw2/Interview_Notes.md`, research documents, schema and data are all in there. **They are reference only, not the answer key.**

**Development standard: follow the order below, and stop after each step so I can confirm before you move to the next one.**

**Step 1 · First CLAUDE.md + repo skeleton**
- Use the `scaffolding-project-repo` skill.
- Create the directories following the monorepo structure in section 3 of the master plan, and write a first `CLAUDE.md`: tech stack, document priority, hard rules, workflow.
- `.gitignore` must include `.env*`, `.venv/`, `node_modules/`, and the large files in `data/external/**`. Also write `.env.example` (variable names only, no values).
- In this step, run `git init` locally; **do not push**.

**Step 2 · Master PRD + feature PRDs**
- Use `superpowers:brainstorming` in dialogue with me.
- Write `docs/PRD.md` and `docs/features/*.md`, starting from the feature list in section 4 of the master plan, confirming each one with me.
- Template for each feature PRD: user stories, acceptance criteria, data dependencies, analytics metrics, open questions.
- Ask me about each conflict with design.md one by one (platform wording, decision-time target, group recommendations, whether Swipe and Passport are in the MVP), and record the decisions in `docs/decisions.md`.
- Interview content may be cited as conclusions and anonymised quotes; **do not copy transcripts or recordings into the repo** (the repo is public).

**Step 3 · Iterate on CLAUDE.md**
- Update CLAUDE.md to match the final PRD: feature scope, hard product rules (dietary restrictions must never be violated, dishes with unknown ingredients are hidden by default, only mains are recommended, etc.), and the path of each feature PRD.

**Step 4 · DESIGN.md**
- Use the `design-from-prototype` skill.
- The prototype is at `../_backup_2026-12-17/pkg/prototype/flavor-hunter-prototype.html`; the old spec is at `../_backup_2026-12-17/design.md`.
- Simplification is required: remove unnecessary animations and return to an iOS-native style (system font, standard navigation bar and tab bar, standard sheets, few custom animations). Next.js does the mobile layout; a SwiftUI version comes later.
- First give me a "keep / remove / simplify" list to confirm, then write `docs/DESIGN.md`.

**Step 5 · GitHub**
- Before pushing, show me the list of files to be uploaded and confirm there are no secrets and no interviewee personal information.
- After I agree, push with `gh repo create Kmegamind/flavor-hunter --public --source . --push`.
- Set up GitHub Actions CI (lint, tests; add `dbt build` once dbt is wired up).

**Step 6 · GitHub Issues + sprint planning**
- Break each feature PRD into issues, each with acceptance criteria, dependencies and labels (`area:data` / `area:model` / `area:web` / `area:docs`).
- Use milestones to split the work into sprints, suggested as follows (can be adjusted):
  - Sprint 1: Next.js Hello page live on Vercel, Supabase project and migrations, raw and staging layers of the data pipeline (Python + dbt)
  - Sprint 2: full pipeline run end to end (matching, validation, deduplication, recalibration, loading) + dbt tests + Dagster scheduling; 17-dimension statistical audit
  - Sprint 3: taste model written as code + evaluation tool (comparison against the popular-dishes baseline, bootstrap confidence intervals); Auth and user data (RLS)
  - Sprint 4: Onboarding / Today / Swipe / My Taste UI, server-side AI features, Playwright main flow
  - Sprint 5: launch to friends, analytics, Tableau dashboard
- Write the sprint plan into `docs/sprints/` and give it to me to confirm.

**Step 7 onwards · Sprint development**
- Use the `shipping-backlog-issues` skill, one issue at a time, one branch and one PR per issue.
- Write tests first (`superpowers:test-driven-development`), and run verification before claiming completion (`superpowers:verification-before-completion`).
- Database changes go only through `supabase/migrations`.
- At the end of each sprint, write a short retrospective and put it in `docs/sprints/`.

Now please start by reading the documents. When you are done, tell me in plain language: what you understand the goal to be, and how you plan to do Step 1. Then wait for my confirmation.
