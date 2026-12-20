# How should Today and Swipe rank dishes? Dish priors, challenge levels and exploration

Date: 2026-12-20 · Status: **research and proposal; nothing here is decided until the owner signs it in
`docs/decisions.md`** · Serves: PRD §6, AC-02-04 to AC-02-06, AC-02-11, AC-02-20, AC-03-01 to AC-03-03,
AC-11-24 to AC-11-28 · No code, live database or LLM call was used. Catalog numbers come from the git-ignored
`data/staging/` build of 2026-12-20 (method in §1.3).

## Executive summary

- **Problem:** Today ranks by taste fit only, so a dish few people warm to quickly competes equally with crowd-pleasers; one off-putting first pick can cost trust.
- **Interviews:** fear of a bad new pick keeps 4 of 7 in a rut, yet their best food memories were discoveries (P1, P2, P4).
- **Facts:** a binary `gated` flag (126 of 2,237 dishes, no written rubric) is used by Swipe but ignored by Today.
- **Fame is biased:** Wikidata covers 57 % of dishes, and the median fame per cuisine region ranges from 4 to 27 language editions.
- **Others:** services that publish detail mix relevance with priors, exploration (bandits) and diversity rules; none publishes a rule for "challenging" food.
- **Research:** neophobia and disgust belong to the person and are learned; visibility and repeated exposure change acceptance; popularity priors miscalibrate.
- **Recommend option C, staged.** Now: a place-free 0–3 **challenge level** (LLM draft + human spot check) as a guardrail and a small penalty that fades with learned openness.
- Home picks are exempt. Level 3 stays locked until the user shows openness, then appears at most once per 3 days. Fame stays out of the score.
- **About 30 active users:** one Thompson-sampled stretch slot. **About 3,000 Today sessions:** a per-dish acceptance prior, normalised within each region.
- **Evaluation:** the frozen NDCG@6 study cannot judge this; five pre-written exploratory checks (§5) decide it. **Eight open decisions** with defaults (§6.5).

## Options compared

Scores: ++ strong, + good, 0 neutral, − weak, −− poor. "Now" means with zero users.

| Criterion | A. Taste fit only (today) | B. Taste fit + fixed popularity prior | C. Taste fit + challenge prior with learned openness + level-3 cap (**recommended**) | D. Bandit stretch slot | E. Hide challenging dishes by default, opt-in rule |
|---|---|---|---|---|---|
| First-session risk of an off-putting pick | −− | + | ++ | − (alone) / ++ (with C) | ++ |
| Discovery for adventurous users | + | −− (homogenises) | + | ++ | − (until opt-in) |
| PRD §6.3 steer with food, no controls | ++ | ++ | ++ (learned from swipes) | ++ | − (adds a control) |
| PRD §6.8 every culture at full size | ++ | −− (fame favours well-documented cuisines) | + (place-free rubric, home exempt, audited) | + | − (a visible "challenging" label risks exotic framing) |
| Taste of home promise (§6.6) | ++ | − (home dishes may be "unpopular") | ++ (home exempt) | ++ | − (home dishes could be hidden) |
| Data needed now | none | sitelinks (57 % coverage) | challenge label (LLM draft + spot check) | user responses (none yet) | challenge label |
| Engineering effort in this stack | 0 | S | M (dbt column, label run, engine term, tests) | M–L (posterior state, logging) | S–M (new rule, UI copy) |
| Can the frozen eval plan judge it? | yes (it is `full`) | partly (rated dishes only) | exploratory checks only (§5) | not offline; needs logged exposure | exploratory checks only |
| Main risk | first-session "yuck" | popularity bias, filter bubble | label bias, cap too strict | random-feeling picks with little data | paternalism, hidden cultures |

## 1. Our current plan

### 1.1 How Today ranks now

`rankToday` (`apps/web/src/engine/today/rank-today.ts`) is pure and seeded. In order:

1. **Eligibility first:** the shared `eligible()` hard-filters dietary rules, heat, numbing, skips and Not for me
   (AC-02-07). Nothing below can override it, and this proposal does not touch it.
2. **Meal roles:** mains only; at Peckish, snacks and small plates too, with a +1 bonus that ranks them above every
   main (AC-02-05).
3. **Score** = `tasteFit` (weighted mean of 1 − |dish − sweet spot| over the weighted dimensions in
   `engine_config`, `apps/web/src/engine/profile/fit.ts`) + 0.3 × richness bias by hunger + Peckish bonus − 0.3 for a
   favourite's concept + 0.02 seeded jitter. Cook at home additionally penalises dishes over the time limit.
4. **No repeats** from the last refresh unless fewer than 6 fresh concepts remain (AC-02-04).
5. **Taste of home first** (AC-02-11), then alternate Cook / Eat out, no concept twice.

There is **no dish-level prior** and no use of `isGated` on Today (`docs/known-issues.md`, 2026-12-18). The
"Something new" swap (AC-02-20) is the only explicit exploration control. The profile itself starts from
`region_priors` (the flavour means of the home's cuisine region) plus the three favourites and a heat seed (AC-01-21).

### 1.2 How Swipe chooses cards

`buildBatch` (`apps/web/src/engine/swipe/batch.ts`) does not rank by taste fit. It builds 10 eligible, unseen
dishes: 6 mains, 2 small, 2 sweets. It spreads them across countries and hides `gated` dishes until the user has made 3 Curious
swipes (AC-03-03). Curious is stored as a hidden **openness signal**. The design vocabulary already names an
"Openness score" that is never shown (`docs/DESIGN.md` §9).

### 1.3 What data exists

| Data | State on 2026-12-20 |
|---|---|
| Catalog | 2,237 dishes, 1,680 mains, 264 snacks and small plates; all flavour labels are LLM drafts |
| `gated` flag | 126 dishes (90 mains, 23 snacks or small plates), in 34 of 36 cuisine regions |
| Wikidata match (counted, best per dish) | 1,273 of 2,237 dishes (57 %); median sitelinks 14 |
| Wikidata fame by cuisine region | regional coverage from 22 % to 81 %; regional median sitelinks from 4 to 27 |
| Users, swipes, meal logs, ratings | none yet; the rating study (#79) has not started; owner pilot first |

Method: `data/staging/catalog_dishes.csv` joined to the counted best Wikidata match in
`external_match_candidates.csv` and `wikidata_items.csv`, grouped by the catalog's `region` field. Descriptive only:
no CI is claimed, because these are counts of the whole catalog, not a sample.

The `gated` list shows why a binary flag is not enough. It mixes offal and blood dishes, insects, fermented fish, raw
fish bowls and rolls, a milk pudding made with chicken, and an uncommon-species steak under one bit, with no written rubric. Today ignores the flag
entirely, so at Peckish a toasted-grasshopper snack competes for the 264-dish small-plate pool, 23 of which are
gated.

### 1.4 The evaluation plan (frozen design, #99 rankers)

`docs/research/model-evaluation-plan.md` (approved 2026-12-18) compares three rankers on each rater's eaten-and-rated
dishes: **full** (the engine's per-dish score), **region-only** (`favouriteWeight` = 0) and **popular**
(leave-one-user-out smoothed Loved share, `m` ∈ {1, 3, 10}, ties broken by Wikidata sitelinks). The primary metric is NDCG@6
(Loved 2, Fine 1, Not for me 0). The split is ⅓ development and ⅔ evaluation, with a 10,000-resample paired bootstrap,
Holm across 2 comparisons and an MUI of 0.05. Slot rules are left out. A secondary metric, **would-try NDCG@6** on
uneaten dishes (Yes 2 / Maybe 1 / No 0), is exploratory. Stage 1 is an owner-only pilot with no verdict.

Two consequences for this decision:

- The primary set is dishes people **have eaten**, so it barely contains challenging dishes. It cannot tell whether a
  challenge prior helps. The would-try set is the only part of the study that measures willingness for unfamiliar dishes.
- §2 to §8 of the plan are frozen once the freeze record exists. Any new ranker must be added **before** the freeze
  with the owner's approval, or reported as exploratory (plan §11). §5 below takes the exploratory route.

## 2. What other products do

Few food products publish their ranking. Where nothing official exists we say "not public" instead of guessing.

| Product | What is public | Cold start / popularity / exploration / challenging items | Publishes engineering detail? |
|---|---|---|---|
| Yummly | A "taste profile" from explicit settings (diet, allergies, liked and disliked ingredients) plus Yums and "not interested" feedback; the company blog describes taste sliders from hate to love ([Yummly blog](https://web-website-spa-production.production.yummly.com/dish/464207/just-for-you-yummly-personalized-recommendations), [features](https://web-website-spa-production.production.yummly.com/dish/409631/yummly-features-you-need-to-know-about)) | Cold start by explicit preferences. Ranking method, popularity use and challenging items: not public. | Blog posts and a patent ([US9633456B2](https://patents.google.com/patent/US9633456)), no ranking paper |
| Samsung Food (Whisk) | "Food AI" combines saved recipes, likes, dietary restrictions, retailer, location, weather and seasonality ([Samsung Newsroom](https://news.samsung.com/global/samsung-announces-global-launch-of-samsung-food-an-ai-powered-personalized-food-and-recipe-service), [Samsung US](https://news.samsung.com/us/new-food-ai-looks-inside-fridge-help-find-perfect-things-cook-already/)) | Ranking internals: not public | Press releases only |
| Mealime | Diet, allergies and dislikes set at setup filter the recipe pool ([Mealime support](https://support.mealime.com/article/60-choose-your-dislikes)) | Filter-based; whether it learns from behaviour: not public | No |
| Tasty (BuzzFeed) | Tag search personalised from implicit clicks and compared with "most popular recipe in the tag"; related recipes via word2vec ([BuzzFeed Tech post via Hacklines](https://hacklines.com/en/editions/46727/click), [PyData 2017](https://pydata.org/nyc2017/schedule/presentation/65/)) | Popularity is the explicit baseline | Yes (2017–2018) |
| Allrecipes | 2008 app ranked by "search behaviors, ratings and reviews" of visitors; a later redesign added a personalised feed of "trending, seasonal and recommended" ideas ([IntoMobile 2008](https://www.intomobile.com/2008/12/17/allrecipescoms-dinner-spinner-iphone-app-makes-finding-recipe-ideas-convenient/), [Mobile Marketer](https://www.marketingdive.com/ex/mobilemarketer/cms/sectors/food-beverage/23141.html)) | Popularity-led; current method: not public | No |
| Cookpad | A 2020 talk: cooking reports cluster on popular recipes, so a diversity re-ranker allows one result per recipe per page ([Tech Kitchen #24 slides](https://speakerdeck.com/9toon/cookpad-tech-kitchen-number-24)); academic work on Cookpad search logs ([arXiv 2105.05710](https://ar5iv.labs.arxiv.org/html/2105.05710)) | Explicit counter to popularity concentration | Talks and papers |
| Xiachufang | No technical description found | Not public | No |
| Yelp | Learned user and business vectors, top-k by dot product; early recommendations were hand-written heuristics ([hybrid features, 2022](https://engineeringblog.yelp.com/2022/04/beyond-matrix-factorization-using-hybrid-features-for-user-business-recommendations.html), [ML platform](https://engineeringblog.yelp.com/2020/07/ML-platform-overview.html)) | Details of popularity and exploration: not public | Yes |
| Google Maps (local) | Ranked by relevance, distance and **prominence** (how well known, links, reviews); the exact algorithm is confidential ([Google Business Profile help](https://support.google.com/business/answer/7091?hl=en)) | Prominence is a fame prior | Help page only |
| Uber Eats | Two stages (candidate generation, personalised ranking); a GraphSAGE model on user–dish graphs; new dishes get embeddings from description text or images ([Uber blog, 2019](https://www.uber.com/blog/uber-eats-graph-learning/)) | Content features handle new dishes | Yes |
| DoorDash | A multi-level bandit orders cuisine filters per consumer. Its cold start covers new consumers and new districts and falls back on broader-level estimates ([Personalized Cuisine Filter, 2020](https://careersatdoordash.com/?p=1031), read via search index; the page refused automated fetch). Thompson sampling for experiments ([MAB platform](https://careersatdoordash.com/blog/experimentation-at-doordash-with-a-multi-armed-bandit-platform/)) | Hierarchical priors plus exploration | Yes |
| Meituan / Dianping | A third-party summary reports "local hot items" for sparse-history users ([besthub summary](https://besthub.dev/articles/how-meituan-supercharges-local-services-with-advanced-recommendation-and-ranking-bb59719d01a8)); Meituan-authored cold-start papers ([arXiv 2408.07278](https://arxiv.org/html/2408.07278v3)) | Popularity for cold start; original blog not retrieved | Papers, yes |
| Netflix | Many algorithms behind the homepage ([Gomez-Uribe and Hunt 2015](https://doi.org/10.1145/2843948)); contextual bandits choose artwork per member ([Basilico, QCon 2018](https://qconsf.com/sf2018/system/files/presentation-slides/2018-11_-_qcon_artwork_personalization_talk.pdf)); calibrated lists ([Steck 2018](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)) | Exploration via bandits; calibration against over-concentration | Yes |
| Spotify | BaRT, a bandit that ranks Home shelves **with an explanation per shelf** ([McInerney et al. 2018](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)); exploration and diversity are separate behaviours ([Mok et al. 2022](https://ojs.aaai.org/index.php/ICWSM/article/view/19324)) | Explore / exploit / explain together | Yes |
| YouTube | Two-stage deep network; an "example age" feature counters the bias toward older, more-exposed videos ([Covington et al. 2016](https://Www.Gwern.net/doc/ai/nn/retrieval/2016-covington.pdf)) | Corrects exposure-driven popularity | Yes |
| TikTok | Top-ranked videos pass a similarity check and too-similar ones are replaced; "enabling new content exploration" is a design goal; some content is ineligible for recommendation ([transparency page](https://www.tiktok.com/transparency/recommendation-system/?lang=en), [2021 update](https://newsroom.tiktok.com/an-update-on-our-work-to-safeguard-and-diversify-recommendations?lang=en)) | Diversity rule plus hard eligibility | Newsroom posts, no papers on ranking |

**Pattern.** The services that publish detail do not rely on relevance alone. They add:

1. A **prior** for cold start: regional popularity at Meituan, hierarchical estimates at DoorDash, prominence at Google.
2. A **controlled dose of exploration**: bandits at Spotify, Netflix and DoorDash.
3. **Diversity or calibration rules** after ranking: TikTok, Cookpad, Steck.

None of the public sources describes a "challenging item" level for food. That part of our design has no product
precedent we can cite. The closest analogue is TikTok's hard eligibility tier for content not suitable for a broad
audience, which is a filter, not a weight.

## 3. What the research says

**Food recommenders.** Food recommendation is still studied less than other domains, and much of the work targets
health ([Trattner and Elsweiler 2017](https://arxiv.org/abs/1711.02760)). The food-computing survey treats
recommendation as one task among recognition, retrieval and monitoring
([Min et al. 2019](https://arxiv.org/abs/1808.07202)). No standard benchmark exists for "acceptability" of a dish to
a stranger.

**Popularity bias and calibration.** Accuracy-trained recommenders crowd out a user's minority interests. Steck's
calibration re-ranks a list so that its mix matches the user's own mix, measured with KL divergence
([Steck 2018](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)). Popularity bias hurts most
the users who care least about popular items, and it goes with worse calibration
([Abdollahpouri et al. 2019](https://arxiv.org/abs/1910.05755)). For us, a fame prior would push every user toward
well-documented cuisines. Our own data show that fame differs by region (§1.3).

**Diversity and serendipity.** MMR picks each next item by trading relevance against similarity to items already
chosen, with one weight λ ([Carbonell and Goldstein 1998](https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf)).
A survey of beyond-accuracy goals finds that diversity, novelty and coverage move together under re-ranking
([Kaminskas and Bridge 2016](https://research.ucc.ie/en/publications/diversity-serendipity-novelty-and-coverage-a-survey-and-empirical/)).
Today already enforces one form of diversity: no concept twice.

**Exploration vs exploitation and cold start.** Contextual bandits (LinUCB) gained most when data were sparse
([Li et al. 2010](https://arxiv.org/abs/1003.0146)). Thompson sampling is simple and competitive
([Chapelle and Li 2011](https://papers.nips.cc/paper/2011/hash/e53a0a2978c28872a4505bdb51db06dc-Abstract.html)).
Cold-start work recommends combining content and collaborative data and always benchmarking against simple heuristics
([Schein et al. 2002](https://repository.upenn.edu/cis_papers/135)). Spotify shows that the explanation can be part
of what the bandit chooses ([McInerney et al. 2018](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)).

**Food neophobia and variety seeking.** Food neophobia is a measurable trait. The 10-item scale predicted choices in
lab food tasks and was linked to trait anxiety, age and experience seeking, but not to gender
([Pliner and Hobden 1992](https://scholar.uwindsor.ca/psychologypub/39)). In other words, openness is a property of the
**person**. That supports learning openness per user instead of assuming it from where they come from. Repeated
tasting raised liking and intake of a disliked vegetable in a randomised trial with children
([Wardle et al. 2003](https://pubmed.ncbi.nlm.nih.gov/12781165/)). About five exposures were enough in another trial
([Caton et al. 2013](https://pubmed.ncbi.nlm.nih.gov/23110783/)). Liking follows an inverted U with exposure: overexposure lowers it
([mere-exposure literature](https://en.wikipedia.org/wiki/Mere-exposure_effect), from Zajonc 1968). The evidence
on exposure is mostly from children, so treat transfer to adults as a hypothesis.

**Disgust and novel foods.** Disgust differs from distaste, which is rejection for taste, smell or texture. Disgust
centres on animal-origin substances and contamination
([Rozin and Fallon 1987](https://researchdiscovery.drexel.edu/esploro/outputs/journalArticle/A-Perspective-on-Disgust/991019183926304721)).
Insect acceptance among Western consumers is low, with disgust and neophobia as the named barriers
([Hartmann and Siegrist 2017](https://ernaehrungs-umschau.de/english-articles/21-03-2017-insects-as-food-perception-and-acceptance)).
Disgust is lower when insects are an invisible, ground ingredient, and visible crickets combined with familiar foods
drew very negative responses (studies reviewed by [Fischer and Steenbekkers 2018](https://pmc.ncbi.nlm.nih.gov/articles/PMC5974696)).
The same review reports consumers telling apart an insect familiar in their own food culture from an unfamiliar one.
Across five countries, processed mealworms were accepted more than whole ones
([cross-country mealworm study](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9833582/)). Two lessons follow.
**What is on the plate and how visible it is** predicts rejection. **Who finds it hard is learned and varies.** So the
label must describe the dish, and the reaction must be learned from the user.

**Crowd-pleaser cooking traits (Maillard browning).** Maillard products give roasted and meaty notes. A review
concludes that they can raise **or lower** sensory acceptance
([Starowicz and Zielinski 2019, via FAO AGRIS](https://agris.fao.org/search/en/providers/122535/records/65e011e00f3e94b9e5def003)).
A beef study found some aroma-compound classes linked positively and others negatively with liking
([MDPI 2024](https://mdpi.com/2076-3417/14/11/4477)). That is a hypothesis to test, not a rule to hard-code.

**Explanations.** Explanations serve different aims: trust, persuasiveness, effectiveness and others. Persuasion can
lower effectiveness ([Tintarev and Masthoff 2012](https://research-portal.uu.nl/en/publications/evaluating-the-effectiveness-of-explanations-for-recommender-syst/)).
In food, justifications tied to the user's own motivations worked best in crowdsourced studies
([Starke et al. 2023](https://link.springer.com/article/10.1007/s11257-023-09377-8)). For us, a stretch pick should be
explained through food the user already loves, never by its difficulty.

## 4. The user's view

**Who we serve** (PRD §1–§2, anonymised conclusions only):

- **The cautious decider** (P1, P3, P6). Hungry, tired, fears a bad pick: "I have no idea if the one I choose this
  time tastes good or not." (P1). Fear of a bad new pick keeps 4 of 7 in a rut.
- **The discoverer** (P1, P2, P4). Best memories are unplanned discoveries ("I never thought that I would like fish
  soup"). Swipe exists for them (P2: "I don't think I would have ordered that on my own.").
- **The homesick cook** (P1, P3, P4, P5, P7). Home food drives the strongest behaviour. A dish from home is comfort,
  whatever outsiders think of it.
- **The skeptic** (P4, P5, P6). Distrusts ratings and photos and needs reasons. Trust lost early is hard to win back.

**First-session risk is not symmetric.** A boring list costs a swap or a refresh. A pick that triggers disgust tells
the cautious user the app does not know them, and the skeptic stops trusting the rest of the list. This is an inference
from the disgust literature and our interviews, not a measured effect. It argues for caution **only while the app knows
little**, opening up as the user shows openness.

**Taste of home must never be penalised.** A dish that scores level 3 on an ingredient rubric can be everyday home
food for the user who set that home. The home pick is exempt from any challenge penalty or cap. Otherwise a rule
meant to protect new users would quietly shrink their own culture, which breaks PRD §6.6 and §6.8.

**What each user would see** (one example: a new user with no Swipe history picks Peckish):

| Option | Cautious new user | Adventurous user after two batches with several Want to try on bold dishes |
|---|---|---|
| A | Could get a toasted-grasshopper snack or a fermented-fish dish in slot 1 if the flavour vector happens to fit | Same as anyone; bold dishes appear only by chance |
| B | Mostly famous dishes; low risk, but a familiar "greatest hits" list | Still mostly famous dishes: the prior never lets go |
| C | No level-3 dish; level 2 allowed only as a non-first pick | The challenge penalty has faded; a level-3 dish can appear, at most once every 3 days |
| D | One random-feeling "stretch" slot from day one | A stretch slot tuned to what they accepted before |
| E | No challenging dish at all until they find a setting | Same, unless they found and switched on the setting |

## 5. Options in detail

**Shared rules for every option.** Eligibility stays first and stays a hard filter (PRD §6.2). Nothing here is a
weight on a dietary rule. No option names a country or region in rules, code or docs. Every option keeps the Taste of
home guarantee and the no-repeat rule.

### A. Taste fit only (status quo)

- **UX:** most personal, no guardrail; first-session risk depends on luck.
- **PRD fit:** full.
- **Data / effort:** none. **Evaluation:** it is the `full` ranker already in the plan.
- **Risk:** the off-putting first pick; Swipe hides gated dishes while Today does not.

### B. Taste fit + fixed popularity prior

`score = fit + w · fame`, with fame = log sitelinks, scaled 0–1.

- **UX:** safe, familiar and repetitive.
- **PRD fit:** poor on §6.8. Fame is missing for 43 % of dishes, and the regional medians differ about seven-fold (4 vs 27).
  A fixed weight would therefore shrink some cuisines for every user, permanently.
- **Data / effort:** sitelinks exist now; small.
- **Risks:** popularity bias and filter bubbles ([Abdollahpouri et al. 2019](https://arxiv.org/abs/1910.05755)). It
  also duplicates the `popular` baseline that the engine must beat, so it would blur the evaluation.
- **Fix if ever used:** use the dish's fame percentile **within its own cuisine region**. The same rule applies to
  every region, so no place is special-cased, and every culture keeps its own "well-known dishes".

### C. Taste fit + challenge prior with learned openness + level-3 cap (owner's proposal, refined)

`score = fit + existing terms − w(u) · challenge(d)`, where:

- `challenge(d)` ∈ {0, 1, 2, 3} comes from the rubric in §6.2, scaled to 0–1.
- `w(u) = w0 · (1 − openness(u))`.
- `openness(u)` is a 0–1 estimate learned from the user's own food actions: Curious on any dish, plus Want to try and
  Eat this on level ≥ 1 dishes, minus Nope and Not for me on level ≥ 1 dishes. It is shrunk towards a cautious prior
  when there is little evidence (a Beta–Binomial mean).
- `w0` must be large enough that a level-3 dish never outranks a level-0 dish with the same fit for a new user, and no larger.

Plus guardrails:

1. Home picks are exempt.
2. Level 3 is never shown before openness is unlocked (the current AC-03-03 idea, carried over to Today).
   After that, at most one level-3 dish per 3 local days.
3. At most one level ≥ 2 dish among the six, never in the first slot of the selected segment.

Fame is not in the score.

- **UX:** cautious at first, opening up only through food actions.
- **PRD fit:** §6.3 holds, because the user steers by swiping, not by a setting. §6.8 holds if the rubric is
  place-free and audited.
- **Data:** a new catalog column (§6.2) now; openness from existing Curious and ledger events.
- **Effort:** medium. It needs a dbt column and migration (a live-DB PR for the owner), a label run with a spot check,
  an engine term in `engine_config`, the cap and its tests.
- **Risks:** bias in the label (§6.2), and a cap so strict that bold users feel held back. Mitigate the second with
  the openness unlock.

### D. Contextual bandit / one "stretch" slot

One of the six slots, after the home pick, is chosen by Thompson sampling. The arms are challenge levels or
"far from usual flavours" bands, and the reward is Want to try or Eat this rather than Nope.

- **UX:** good discovery once there is data. With no data it feels random.
- **PRD fit:** good, if the reason is food-writer style.
- **Data:** logged exposures and responses per user. The `picks_shown` and `card_signal` events exist; the
  exposure probability must be logged too, for offline evaluation ([Li et al. 2010](https://arxiv.org/abs/1003.0146)).
- **Effort:** medium to large (posterior state per user, logging, tests).
- **Risk:** exploring before the app knows anything is exactly the first-session risk.
- **Best use:** combined with C from stage 1.

### E. Hide challenging dishes by default; opt-in rule in My rules

- **UX:** safest first session. Bold users must find a setting first.
- **PRD fit:** My rules are allowed filters (§6.3). But the setting needs a visible name for the category, and every
  candidate wording ("adventurous", "unusual") frames some cuisines as strange, which is a PRD anti-goal.
  `docs/DESIGN.md` §9 bans "acquired taste" on screen.
- **Risk:** paternalism; hidden cultures; home dishes hidden unless exempt. **Effort:** small to medium.

### How we would evaluate (criteria written before any result)

The frozen primary analysis is not changed. These checks are **exploratory**, reported next to it in #109.

| Check | Data | Pick C over A only if | Pick B (within-region fame) over C only if |
|---|---|---|---|
| E1. Level-3 exposure for new users | Deterministic replay over the 34 synthetic personas and their seeds (existing safety-suite fixtures), first 3 simulated days | C shows 0 level-3 dishes to every persona before unlock (a rule, so it must be exactly 0). Under A, the count is reported. | not applicable |
| E2. Home guarantee | Same replay | 100 % of sets with an eligible home dish keep a home pick (must not regress) | same |
| E3. Culture coverage | Same replay; share of picks per cuisine region vs that region's share of eligible dishes | No region's exposure falls below 0.5 × its eligible share under C, where it was above that under A | Same bound for B; B fails if any region falls below it |
| E4. Would-try NDCG@6 (C − A) | Rating study, uneaten dishes, evaluation users, plan §5 secondary 2, same bootstrap | Point estimate ≥ 0 and 95 % CI lower bound > −0.05 (non-inferior), so the guardrail does not cost willingness | B − C ≥ 0.05 with CI lower bound > 0 |
| E5. Eaten NDCG@6 (C − A) | Primary set, same users | 95 % CI lower bound > −0.05 (C must not harm eaten-dish ranking by more than the MUI) | same |

Reading the result: C is chosen when E1 to E3 pass and E4 and E5 show no harm beyond the MUI. A "win" is not
required, because C is a safety guardrail, not an accuracy claim. With about 20 evaluation users the CIs will be wide
(plan §6). If E4 or E5 is inconclusive, C stays, because it rests on E1 to E3 and on product rules. If E4 or E5
shows harm, w0 is halved and retested on development users only. D cannot be judged offline before logged,
randomised exposures exist. It is judged later with the replay method of [Li et al. 2010](https://arxiv.org/abs/1003.0146), against
pre-written criteria in its own plan.

## 6. Recommendation

### 6.1 Staged plan

| Stage | When | What switches on |
|---|---|---|
| **0: now** (no user data) | Next sprint | Challenge level 0–3 replaces `gated` in the catalog. Swipe keeps AC-03-03, now with level ≥ 2. Today gets the penalty `w(u)`, the level-3 lock and cap, the one-bold-pick limit and the home exemption. Fame stays a tie-break only (as in the eval plan). |
| **1: about 30 active users** with at least one completed Swipe batch each | After the owner pilot and first friends | One Thompson-sampled stretch slot per Today set, only for users whose openness is unlocked; exposure probabilities logged; the Peckish small-plate pool included |
| **2: about 3,000 Today sessions** | Later | A per-dish acceptance prior: (Want to try + Eat this) / impressions, smoothed with `m` pseudo-counts like the `popular` baseline, **normalised within each cuisine region**, as a small extra term. Evaluated on new data before it ships. |

Why about 3,000 sessions: about 1,944 dishes can appear on Today (mains, snacks, small plates). A per-dish rate needs
about 10 impressions per dish before it moves away from its prior. That is about 19,000 impressions, or about 3,200
sessions of 6 picks. This is arithmetic, not a power analysis. Until then, pooling by challenge level (4 groups) is
the only acceptance signal with enough data.

### 6.2 The challenge label: culture-neutral by construction

**Definition.** The challenge level describes **what is on the plate and how it is presented**. It is never a property
of a place. No input, prompt, rule or test may mention a country, region or cuisine.

| Level | Rubric (any one criterion sets the level; the highest applies) |
|---|---|
| 0 | None of the below |
| 1 | Offal, blood or raw meat or fish as a **minor** component; a strongly fermented seasoning; a less commonly farmed animal served as an ordinary cut |
| 2 | Offal or blood as the **main** component; raw meat as the main component; heads, feet or faces visible on the plate; strongly fermented fish or meat as the main component |
| 3 | Whole or visible insects, larvae or worms; served alive or still moving; fertilised or embryonic eggs; fermentation with a putrefaction-level aroma as the main component |

The owner's draft included "rare animals" at level 3. We recommend replacing it with "less commonly farmed animal" at
level 1 and "visible head, face or feet" at level 2. Which animals count as rare is cultural. Visibility predicts
rejection in the insect studies (§3).

**Process** (mirrors the native-name draft flow behind a 100-row spot check):

1. Write the rubric into `pipeline/` as a versioned file, with examples taken from ingredients only.
2. The LLM drafts a level and the criterion that triggered it from the dish's ingredient list and flavour grammar.
   Name, country and region are withheld from the prompt.
3. Cross-check with existing fields: `funky_ferment` ≥ 0.9 without level ≥ 2, or level 3 without a matching
   ingredient, goes to review.
4. A person spot-checks 100 stratified rows, and agreement is reported with a CI. Pass bar, written now: Cohen's
   kappa lower 95 % bound ≥ 0.6 on the level, and no level-3 disagreement left unresolved.
5. **Bias audit, descriptive only:** the share of level ≥ 2 per cuisine region is published. A region above 3 × the
   catalog share triggers a **re-read of those rows against the rubric**, never a per-region adjustment.
6. A dbt test checks that levels are in 0–3 and have a criterion. A repo test greps that the challenge code and prompt
   contain no place names.

### 6.3 Guardrails

1. Dietary eligibility stays first and is never a weight.
2. Home picks are exempt from the penalty and the cap.
3. Level 3 is locked until openness is unlocked. Proposed unlock: 3 Curious swipes as in AC-03-03, **or** 1 Want to try on a
   level ≥ 2 dish.
4. After unlock: at most 1 level-3 dish per 3 local days, at most 1 level ≥ 2 dish per set, never in slot 1.
5. The challenge level and openness are **never shown**: no badge, no "bold" tag, no "acquired taste" (DESIGN §9).
   Reasons link the dish to food the user loves.
6. The prior weight and caps live in `engine_config` with a version bump. They are tuned on development users only (plan §4).
7. "Something new" stays a one-tap way to explore; it respects the level-3 lock.
8. The Maillard "crowd-pleaser" idea stays a hypothesis. If tested, an LLM-drafted `browned` flag is correlated with
   would-try answers as an exploratory analysis, and is never hard-coded.

### 6.4 What changes in the specs (only after sign-off)

- AC-03-03: "catalog flag `gated`" becomes "challenge level ≥ 2". The unlock rule becomes shared with Today.
- A new Today acceptance criterion for the lock, the cap, the one-bold-pick limit and the home exemption, citing PRD §6.6 and §6.8.
- AC-11: a new catalog field `challenge_level` with source and version, plus the audit report.
- `docs/known-issues.md` "`isGated` is unused" is partly out of date (Swipe uses it since #46). It is resolved by this change.

### 6.5 Open decisions for the owner

| # | Decision | Recommended default |
|---|---|---|
| 1 | Adopt option C (staged) as the ranking direction? | Yes |
| 2 | Replace `gated` with the 0–3 challenge level and the §6.2 rubric, dropping "rare animals" at level 3? | Yes; `gated` derived as level ≥ 2 during the migration |
| 3 | Exempt Taste of home picks from the penalty and cap? | Yes |
| 4 | Level-3 rule on Today | Locked until unlock (3 Curious or 1 Want to try on a level ≥ 2 dish); then at most 1 per 3 local days; never slot 1 |
| 5 | Use Wikidata fame in the score? | No; tie-break only. Revisit within-region fame after the rating study's would-try data |
| 6 | Stretch slot (D) at stage 1? | Yes, one slot, only after unlock, from about 30 active users |
| 7 | Opt-in rule in My rules (E)? | No |
| 8 | Add the §5 checks E1–E5 to #109 as exploratory (frozen verdict unchanged)? | Yes, recorded in the plan's §11 change log before the freeze record |

## References

Product sources (accessed 2026-12-20): Yummly [blog](https://web-website-spa-production.production.yummly.com/dish/464207/just-for-you-yummly-personalized-recommendations) and [features](https://web-website-spa-production.production.yummly.com/dish/409631/yummly-features-you-need-to-know-about), [US9633456B2](https://patents.google.com/patent/US9633456);
[Samsung Food launch](https://news.samsung.com/global/samsung-announces-global-launch-of-samsung-food-an-ai-powered-personalized-food-and-recipe-service), [Whisk Food AI](https://news.samsung.com/us/new-food-ai-looks-inside-fridge-help-find-perfect-things-cook-already/);
[Mealime support](https://support.mealime.com/article/60-choose-your-dislikes);
[Tasty tag search](https://hacklines.com/en/editions/46727/click), [Tasty PyData 2017](https://pydata.org/nyc2017/schedule/presentation/65/);
[Allrecipes 2008](https://www.intomobile.com/2008/12/17/allrecipescoms-dinner-spinner-iphone-app-makes-finding-recipe-ideas-convenient/), [Allrecipes redesign](https://www.marketingdive.com/ex/mobilemarketer/cms/sectors/food-beverage/23141.html);
[Cookpad Tech Kitchen #24](https://speakerdeck.com/9toon/cookpad-tech-kitchen-number-24), [Cookpad search paper](https://ar5iv.labs.arxiv.org/html/2105.05710);
[Yelp hybrid features](https://engineeringblog.yelp.com/2022/04/beyond-matrix-factorization-using-hybrid-features-for-user-business-recommendations.html), [Yelp ML platform](https://engineeringblog.yelp.com/2020/07/ML-platform-overview.html);
[Google local ranking](https://support.google.com/business/answer/7091?hl=en);
[Uber Eats graph learning](https://www.uber.com/blog/uber-eats-graph-learning/);
[DoorDash cuisine filter](https://careersatdoordash.com/?p=1031), [DoorDash MAB platform](https://careersatdoordash.com/blog/experimentation-at-doordash-with-a-multi-armed-bandit-platform/);
[Meituan summary](https://besthub.dev/articles/how-meituan-supercharges-local-services-with-advanced-recommendation-and-ranking-bb59719d01a8), [Meituan cold-start paper](https://arxiv.org/html/2408.07278v3);
[Netflix artwork talk](https://qconsf.com/sf2018/system/files/presentation-slides/2018-11_-_qcon_artwork_personalization_talk.pdf);
[TikTok transparency](https://www.tiktok.com/transparency/recommendation-system/?lang=en), [TikTok 2021 update](https://newsroom.tiktok.com/an-update-on-our-work-to-safeguard-and-diversify-recommendations?lang=en).

Papers:
- Abdollahpouri, H., Mansoury, M., Burke, R., Mobasher, B. (2019). The impact of popularity bias on fairness and calibration in recommendation. [arXiv:1910.05755](https://arxiv.org/abs/1910.05755)
- Carbonell, J., Goldstein, J. (1998). The use of MMR, diversity-based reranking. SIGIR. [PDF](https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf)
- Caton, S. J., et al. (2013). Repetition counts: repeated exposure increases intake of a novel vegetable. Br J Nutr. [PubMed 23110783](https://pubmed.ncbi.nlm.nih.gov/23110783/)
- Chapelle, O., Li, L. (2011). An empirical evaluation of Thompson sampling. NIPS. [link](https://papers.nips.cc/paper/2011/hash/e53a0a2978c28872a4505bdb51db06dc-Abstract.html)
- Covington, P., Adams, J., Sargin, E. (2016). Deep neural networks for YouTube recommendations. RecSys. [PDF](https://Www.Gwern.net/doc/ai/nn/retrieval/2016-covington.pdf)
- Gomez-Uribe, C., Hunt, N. (2015). The Netflix recommender system. ACM TMIS 6(4). [doi:10.1145/2843948](https://doi.org/10.1145/2843948)
- Hartmann, C., Siegrist, M. (2017). Insects as food: perception and acceptance. Ernaehrungs Umschau 64(3). [link](https://ernaehrungs-umschau.de/english-articles/21-03-2017-insects-as-food-perception-and-acceptance)
- Fischer, A., Steenbekkers, L. (2018). All insects are equal, but some insects are more equal than others. British Food Journal 120(4). [PMC5974696](https://pmc.ncbi.nlm.nih.gov/articles/PMC5974696)
- Consumers' acceptance toward whole and processed mealworms: a cross-country study. [PMC9833582](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9833582/)
- Kaminskas, M., Bridge, D. (2016). Diversity, serendipity, novelty, and coverage. ACM TiiS 7(1). [link](https://research.ucc.ie/en/publications/diversity-serendipity-novelty-and-coverage-a-survey-and-empirical/)
- Li, L., Chu, W., Langford, J., Schapire, R. (2010). A contextual-bandit approach to personalized news article recommendation. WWW. [arXiv:1003.0146](https://arxiv.org/abs/1003.0146)
- Maillard and liking: [Starowicz and Zielinski 2019 (AGRIS)](https://agris.fao.org/search/en/providers/122535/records/65e011e00f3e94b9e5def003), [MDPI Appl. Sci. 2024](https://mdpi.com/2076-3417/14/11/4477)
- McInerney, J., et al. (2018). Explore, exploit, and explain: personalizing explainable recommendations with bandits. RecSys. [PDF](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)
- Mere-exposure effect (Zajonc 1968 and later meta-analysis): [overview](https://en.wikipedia.org/wiki/Mere-exposure_effect)
- Min, W., Jiang, S., Liu, L., Rui, Y., Jain, R. (2019). A survey on food computing. ACM Computing Surveys. [arXiv:1808.07202](https://arxiv.org/abs/1808.07202)
- Mok, L., Way, S. F., Maystre, L., Anderson, A. (2022). The dynamics of exploration on Spotify. ICWSM. [link](https://ojs.aaai.org/index.php/ICWSM/article/view/19324)
- Pliner, P., Hobden, K. (1992). Development of a scale to measure the trait of food neophobia in humans. Appetite 19. [link](https://scholar.uwindsor.ca/psychologypub/39)
- Rozin, P., Fallon, A. (1987). A perspective on disgust. Psychological Review 94(1). [link](https://researchdiscovery.drexel.edu/esploro/outputs/journalArticle/A-Perspective-on-Disgust/991019183926304721)
- Schein, A., Popescul, A., Ungar, L., Pennock, D. (2002). Methods and metrics for cold-start recommendations. SIGIR. [link](https://repository.upenn.edu/cis_papers/135)
- Starke, A., et al. (2023). Tell me why: natural language justifications in food recommender systems. UMUAI. [link](https://link.springer.com/article/10.1007/s11257-023-09377-8)
- Steck, H. (2018). Calibrated recommendations. RecSys. [PDF](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)
- Tintarev, N., Masthoff, J. (2012). Evaluating the effectiveness of explanations for recommender systems. UMUAI. [link](https://research-portal.uu.nl/en/publications/evaluating-the-effectiveness-of-explanations-for-recommender-syst/)
- Trattner, C., Elsweiler, D. (2017). Food recommender systems: important contributions, challenges and future research directions. [arXiv:1711.02760](https://arxiv.org/abs/1711.02760)
- Wardle, J., et al. (2003). Increasing children's acceptance of vegetables; a randomized trial of parent-led exposure. Appetite. [PubMed 12781165](https://pubmed.ncbi.nlm.nih.gov/12781165/)
