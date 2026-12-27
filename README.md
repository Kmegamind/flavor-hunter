# Flavor Hunter

**Taste the world. Keep a taste of home.**

Flavor Hunter turns "I'm hungry and can't decide" into one confident choice. It learns what you like, then picks
a few dishes for you to cook at home or eat out. Every pick comes with a reason in plain words, and there is
always something that tastes like home.

> **Status:** in active development (December 2026). An early version is live at
> [flavor-hunter.vercel.app](https://flavor-hunter.vercel.app): sign-in, onboarding, Today, Swipe, My Taste and
> Passport run on a live Supabase database, with Today and Swipe ranked by the taste model. The redesigned Today,
> Swipe recap, My Taste and recipe screens, and the launch to friends, are still in progress.
> See [Architecture](#architecture) and [Roadmap](#roadmap).

---

## The idea

Choosing what to eat is a small decision people make several times a day, and it is surprisingly hard. There is no
shortage of options; what is missing is **confidence that a new dish will suit you**. Popularity, distance and star
ratings say what suits other people.

Flavor Hunter is built on three ideas:

- **Know the person, not the crowd.** Every pick comes from your own taste profile, learned from the food you react
  to, not from what is trending.
- **Explore from a safe base.** New cuisines feel less risky next to something familiar, so there is always a taste
  of home among the picks.
- **Trust is earned by explaining.** Each pick says why, in a food writer's words, and your dietary rules are never
  broken.

It is for anyone who feeds themselves every day, especially people living far from where they grew up, people who
cook most days and eat out when tired, and people with firm food rules (vegetarian, halal, no pork, allergies).

## What it does

### Today: decide in one look
Tell it how hungry you are (Peckish, Hungry, Starving) and get **3 dishes to cook at home and 3 to eat out**.
- **Taste of home, guaranteed:** at least one pick comes from your home region, and you can always see where it is.
- **"Why this":** two or three sentences in a food writer's voice ("soy, vinegar and garlic simmered until glossy,
  the salty-sour comfort you keep coming back to"), never scores or jargon.
- **Swaps:** spicier, milder, lighter, heartier, quicker, veggie or something new, in one tap.
- **Eat this:** one tap logs the meal and stamps your Passport.

### Swipe: teach it your taste without a survey
Swipe through dishes from around the world: **Nope**, **Curious** or **Want to try**. Every 10 cards, your picks
refresh and the app tells you in plain words what it learned ("You're warming up to sour").

### My Taste: see why it knows you
- An identity card with your flavour style and explorer level.
- Your **comfort zone** for heat, sour, sweet, umami, richness and funk, shown as bands that tighten as the app
  gets surer about you. You steer with food ("Too spicy", "Not for me"), never with sliders.
- Your lists, Loved / Want to try / Not for me, where every "Not for me" can be undone.

### Food Passport
Every dish you actually eat earns a stamp, collected by country and region. Watch your map fill up.

### Recipes and dish lookup
Ask for a recipe for any pick, or look up a favourite that isn't in the library yet. Every AI-generated recipe is
checked against your dietary rules before you see it.

### Your rules are never broken
Set your no-gos once: vegetarian, vegan, halal, no pork, and the nine major allergens (milk, egg, fish, shellfish,
tree nuts, peanuts, wheat/gluten, soy, sesame). They are hard filters. If we don't know whether a dish contains
something you avoid, we hide it.

**Coming next:** group picks: dishes everyone at the table can enjoy, respecting each person's rules.

## The data behind it

| Source | What it gives us | Licence |
|---|---|---|
| **Our dish library** ([`data/seed/catalog/`](data/seed/catalog/README.md)) | 2,237 dishes (1,680 mains) from 150+ countries, each with a 17-dimension flavour and texture profile, an ingredient structure, and a status for each of the 13 dietary rules. LLM-drafted, not yet human-validated | Ours, published under [CC BY 4.0](data/seed/LICENSE) |
| **[Wikidata](https://www.wikidata.org/)** | External check for 57% of our dishes (country, course, aliases, ingredients), plus ~1,000 candidate new mains | CC0 |
| **[WorldCuisines](https://huggingface.co/datasets/worldcuisines/food-kb)** | Second reference for 28% of our dishes: country, course and alias checks | see [`SOURCE.md`](data/external/worldcuisines/SOURCE.md) |

External sources are **references, not the master list**: when they disagree with us (for example, about which
country a dish comes from), they raise a flag for a person to review; they never overwrite our data.
Our dish library ships with the repository, so the pipeline runs from a fresh clone. Raw external data is
fetched by the pipeline at run time and is not stored in this repository.

## How it works

- **A taste model per person.** A short onboarding (home region, three favourite dishes, no-gos, heat tolerance)
  gives a first profile from regional flavour priors; Swipe batches and meal feedback refine it.
- **Retrieval with diversity.** Candidates are matched on flavour and texture, then re-ranked so six picks never feel
  like six versions of the same dish.
- **A re-runnable data pipeline.** One command fetches the sources, validates every dish (flavour values, dietary
  statuses), cleans and matches the external data, and writes a data-quality report on every run.
- **Measured, not assumed.** The 17 flavour dimensions were audited statistically (4–6 independent signals; two
  dimensions found uninformative). Validation studies with pass thresholds fixed in advance come next, and the
  taste model will be compared with a popular-dish baseline on real people's ratings, with confidence intervals.
- **Safety by construction.** Dietary rules are enforced as hard filters, tested across the whole library, and
  re-checked after every AI generation.

## Architecture

```mermaid
flowchart LR
    subgraph Client["Phone browser"]
        UI["Next.js pages<br/>iOS-style UI, light and dark"]
    end

    subgraph Vercel["Vercel"]
        API["Server route handlers<br/>recommendations, eligibility check, AI calls"]
    end

    subgraph Supabase["Supabase"]
        AUTH["Auth<br/>email + Google"]
        DB[("Postgres + pgvector<br/>user tables with RLS<br/>dish catalog marts")]
    end

    LLM["DeepSeek API<br/>recipes, dish lookup, Why this"]

    subgraph Pipeline["Data pipeline (Python, uv)"]
        SRC["Our dish catalog<br/>Wikidata, WorldCuisines"]
        STAGE["Fetch, clean, match<br/>data-quality report"]
        RAW[("raw schema<br/>versioned migrations")]
        DBT["dbt: staging, marts<br/>tested models"]
        SRC --> STAGE --> RAW --> DBT
    end

    ORCH["Dagster + GitHub Actions<br/>scheduled weekly run"]
    AN["Analysis<br/>dimension audit, model vs baseline"]

    UI --> API
    UI --> AUTH
    API --> DB
    API --> LLM
    DBT --> DB
    ORCH -.-> Pipeline
    DB -.-> AN
```

**How a recommendation is made:** the browser asks a server route for picks; the server loads the user's taste
profile and rules, keeps only dishes that pass **one shared eligibility check** (dietary rules, heat, skipped
ingredients), ranks them by taste fit with a diversity re-rank, and asks the LLM (DeepSeek) for the "Why this" text.
The API key never reaches the browser. Every AI-generated recipe is re-checked against the user's rules.

| Part | Status (December 2026) |
|---|---|
| Data pipeline: fetch, clean, match, quality report | Built |
| Postgres: migrations, dbt staging and marts with tests, gated publish to the app catalog tables, CI on Postgres 15 | Built, running on the live Supabase project |
| Weekly scheduled pipeline run (GitHub Actions), stops while a migration is pending | Built |
| Supabase Auth (email link; Google sign-in built), RLS on every user table | Built |
| Web app on Vercel: welcome and sign-in, onboarding, Today, Swipe, My Taste (lists, food rules), Passport, recipes, Settings and account deletion, rating-study pages | Built; early version live at [flavor-hunter.vercel.app](https://flavor-hunter.vercel.app) |
| Taste model (profile, scoring, Today's six slots, swaps, Swipe card stack) wired into Today and Swipe | Built |
| Product spec (PRD, 12 feature specs) and design spec ([`docs/DESIGN.md`](docs/DESIGN.md)) | Done |
| Redesigned Today, Swipe recap, My Taste profile, recipe card back, UI copy file, visual polish | In progress |
| Rating study with outside raters, model vs popular-dish baseline, launch to friends | Open |

## Tech stack

| Layer | Tools |
|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript, deployed on Vercel |
| Backend | Supabase: Auth (email + Google), Postgres with pgvector, Row Level Security on every user table |
| AI | DeepSeek API, server-side only (recipes, dish lookup, "Why this" text) |
| Data pipeline | Python 3.12 + uv; dbt (raw → staging → marts) with tests; Dagster for scheduling |
| Analysis | pandas, SciPy, scikit-learn; Krippendorff's α for annotation reliability; bootstrap confidence intervals |
| Testing | Vitest, Playwright, pytest, dbt tests |
| CI | GitHub Actions on every pull request |

## Quick start

```bash
# Web app
cd apps/web
npm ci
npx playwright install chromium   # once, for end-to-end tests
npm run dev                       # http://localhost:3000
npm run lint && npm test && npm run build && npm run test:e2e

# Data pipeline (from the repo root)
uv run --project pipeline flavor-pipeline all   # fetch → stage → migrate → load → dbt build (needs DATABASE_URL)
uv run --project pipeline pytest pipeline/tests
```
Configuration: copy `.env.example` to `.env` and fill in values. Never commit `.env`.

## Roadmap

- [x] Product requirements and decisions
- [x] External data checks (Wikidata, WorldCuisines) and a tested ingestion pipeline
- [x] Statistical audit of the flavour dimensions
- [x] Design audit of the prototype (iOS-native direction)
- [x] Database layer: migrations, transactional load, dbt staging models with tests
- [x] Design spec, dbt marts and scheduled pipeline runs
- [x] Accounts, onboarding, Today, Swipe, My Taste, Passport (early version live)
- [x] Taste model in code, wired into Today and Swipe
- [ ] Taste model evaluated against a popular-dish baseline
- [ ] Launch to friends; group picks

## Where to find things

| If you want to… | Read |
|---|---|
| Know what we build and why | [`docs/PRD.md`](docs/PRD.md), [`docs/features/`](docs/features/) |
| See how the project was built, with numbers | [`docs/build-log.md`](docs/build-log.md) |
| Know why something is the way it is | [`docs/decisions.md`](docs/decisions.md) |
| Read the data and model research | [`docs/research/`](docs/research/) |
| See the design audit and screenshots | [`docs/design/`](docs/design/) |
| Know the open problems | [`docs/known-issues.md`](docs/known-issues.md) |
| Contribute (human or AI agent) | [`CLAUDE.md`](CLAUDE.md) |
