# Competitive teardown: onboarding, the first recommendations, and unfamiliar food

Date: 2026-12-20 · Status: **research input for round 2 of the recommendation work; nothing here is decided until
the owner signs it in `docs/decisions.md`** · Builds on `docs/research/2026-12-20-recommendation-rules.md` (round 1,
which covers ranking internals; this document does not repeat them) · Serves: AC-01-10 to AC-01-21, AC-02-04,
AC-02-11, AC-02-14, AC-02-17 to AC-02-20, AC-03-03 · No app was installed and no hands-on walkthrough was done:
every product claim comes from a page listed in the references that was opened on 2026-12-20. Claims we could not
open a source for are marked **could not verify** or **not public**.

## Summary

1. We checked 29 products: 11 recipe and meal-kit apps, 7 restaurant and delivery apps, 5 discovery and swipe apps, and 6 taste-onboarding benchmarks outside food, plus the food-chaining method. 28 have at least one opened source (all but Deliveroo).
2. **Food onboarding asks for constraints and categories, not dishes.** Diets, allergies, disliked ingredients and liked cuisines are the norm (Yelp, Google Maps, Samsung Food, Mealime, Yummly, Tasty). Kitchen Stories (2022) is the only food app we found that asks for favourite *dishes*.
3. **Item picks are the pattern outside food.** Spotify asks for artists, Netflix for titles and TikTok for categories. Netflix and TikTok both say that **popular items** fill a skipped step, and that **behaviour soon outweighs the picks**.
4. **No product we found asks "which of these have you had?"** or "how adventurous are you?" during onboarding. Familiarity and openness are always inferred later, or never modelled.
5. **Dietary safety is soft almost everywhere.** Preferences boost results (Yelp, HelloFresh) or become requests to the restaurant (Uber Eats allergy notes). Only recipe apps filter, and they filter by ingredient tags. Nobody publicly hides dishes with *unknown* composition, as we do.
6. **The best explanations name one of the user's own items.** Google Maps' 2020 "Your match" said a restaurant was similar to one the user had starred. TikTok's "Why this video" lists plain reasons. Recipe apps rarely explain a pick.
7. **Users complain about forced comparisons across unlike things** (Beli), feeds in languages they cannot read (Cookpad), and taste models they cannot see (Spotify before Taste Profile).
8. **Exploration that feels safe sits next to something familiar.** Food chaining starts from a liked food and offers "one new food with a favourite food". Kitchen Stories says it wants to coax users out of their "cooking comfort zone" based on their preferences.
9. **Gaps Flavor Hunter can own:** dish-level picks across cultures with native names, a guaranteed taste of home, strict dietary safety, and a "cousin of your favourite" reason for new dishes.
10. **Verdict on the coordinator's portfolio for the first batch:** it is consistent with what works elsewhere and has no direct precedent to copy. Ship it as constraints on the existing ranking. Keep the optional "tap dishes you've had" step off until pre-written trigger criteria fire (§6).

## 1. Scope and method

- **Question.** How do comparable products (a) onboard a new user, (b) build the first feed, (c) handle dislikes
  and allergies, and (d) handle food or content the user is unfamiliar with? How do they explain their picks? What
  does that imply for a first batch that must be both safe and accurate when all we know is a home region, three
  favourite dishes, dietary rules and a heat level?
- **Sources.** Official help pages, newsrooms and engineering blogs first. App Store listings and reputable press
  second. Third-party walkthroughs only where nothing official exists. User complaints are paraphrased from public
  App Store reviews and press, with no names or handles.
- **Limits.** Onboarding screens change often, and many sources are several years old (dates are given). Several
  official pages refused automated fetches (Mealime support, the Delivery Hero and DoorDash engineering blogs,
  Pinterest Engineering on Medium, the Spotify Community); those claims are marked. Where search results described a
  page we could not open, we did not use the description.

## 2. Product by product

### 2.1 Recipe and meal-planning apps

| Product | What onboarding asks | First feed | Dislikes / allergies | Unfamiliar or novel food | Explanations |
|---|---|---|---|---|---|
| Yummly (offline since Dec 2024) | Profile "taste preferences": allergies, special diets, disliked ingredients, favourite cuisines ([Food Fun Family guide](https://foodfunfamily.com/how-to-use-yummly)). The app and website went offline in December 2024 ([Wikipedia](https://en.wikipedia.org/wiki/Yummly)) | Recommendations improve with "Yums" (same guide); method not public | Ingredient-level dislikes and allergy filters | Not public | Not public |
| Samsung Food (formerly Whisk) | Family Hub setup: preferred cuisines, favourite ingredients, allergens, nutrition goals and diets, cooking skill. Then "a list of recipes for the current week" ([Samsung support](https://www.samsung.com/us/support/answer/ANS10006833/)). That page is for the fridge app, and the phone flow **could not be verified** | Weekly plan from those answers | Allergen ingredients "avoided"; separate "foods you dislike" list (same page) | Food AI can blend "flavors from two different cultures" into fusion recipes ([Android Central, 2023](https://www.androidcentral.com/apps-software/samsung-food-app-launch)) | Not public |
| Mealime (shuts down 21 Oct 2026) | Plan type, allergies, dislikes ("over 200 personalization options"); the homepage shows sample plans such as "Allergies: Shellfish · Dislikes: No tofu" ([mealime.com](https://www.mealime.com/)). Support pages refused automated fetch: details **could not verify** | Weekly plan from the pool that passes the filters | Ingredient dislikes as hard filters | Not public | Not public |
| Allrecipes | No current app: smartphone app "no longer available or supported" as of March 2023 ([Wikipedia](https://en.wikipedia.org/wiki/Allrecipes)). Search can require or exclude ingredients | n/a | Ingredient include/exclude in search | n/a | n/a |
| Tasty (BuzzFeed) | Listing: "let us know if you keep any diets, have allergies or want to avoid specific ingredients"; then "we'll only show you recipes that follow your preferences" on Discover and in search ([App Store](https://apps.apple.com/us/app/tasty/id1217456898)). The onboarding screens themselves **could not verify** | "Personalized recommendations" tailored to season, time of day and occasions (same listing) | Diet, allergy and avoided ingredients as filters | Not public | An AI assistant answers recipe questions (same listing) |
| Cookpad | No preference questionnaire found. The getting-started guide says to follow cooks whose recipes match your taste; their recipes fill a "My Network" feed ([Cookpad blog](https://blog.cookpad.com/uk/getting-started-on-cookpad)) | Follow graph plus an Inspiration feed. Premium puts "the most popular recipes at the top of every search" ([App Store](https://apps.apple.com/us/app/cookpad-recipes-homemade-food/id585332633)) | Premium filters | Not public | None found |
| Xiachufang | No questionnaire found in the listing ([App Store, China](https://apps.apple.com/cn/app/id460979760)) | The listing leads with seasonal picks tied to the traditional solar terms and with ranked lists of the most-cooked recipes, i.e. calendar plus popularity | Not public | Not public | Not public |
| HelloFresh | Pick a plan type (meat and veggies, veggie, family-friendly, fit and wholesome, pescatarian, quick) ([HelloFresh](https://www.hellofresh.com/about/menus-and-plans)) | Preferences "won't influence the menu options" but push matching meals "to the top of the list"; if the user does not choose, meals are pre-selected from the preferences ([NBC Select, 2026](https://www.nbcnews.com/select/shopping/hello-fresh-review-rcna166215)) | A boost, not a filter | Not public | Not public |
| Paprika | No onboarding questions: a personal recipe manager that ships with no recipes; the only "suggestions" are categories for the user's own recipes ([paprikaapp.com](https://paprikaapp.com/)) | Empty until the user imports recipes | n/a | n/a | n/a |
| Kitchen Stories | 2022 relaunch: onboarding lets users "select their dietary restrictions and favorite dishes" ([Kitchen Stories Business, 2022](https://business.kitchenstories.com/en/post/kitchen-stories-serviert-personalisierte-user-experience-in-neuem-brand-design)) | An "algorithmic feed" that varies by time of day, season and weather (same post) | Dietary restrictions | The CEO: they want to lure users out of their "Cooking Comfort Zone" and get them to try something else, "based on their preferences and cooking level" (same post). How: **not public** | Not public |
| NYT Cooking | No onboarding questions in the US listing; search by diet and cuisine; save to a Recipe Box ([App Store](https://apps.apple.com/us/app/nyt-cooking/id911422904)) | Editor-curated collections (same listing). How any personal recommendations work: **not public** | Search filters | Not public | None found |

### 2.2 Restaurant and delivery apps

| Product | What onboarding asks | First feed | Dislikes / allergies | Unfamiliar or novel food | Explanations |
|---|---|---|---|---|---|
| Yelp (2019 personalisation) | A home-screen invitation, not a forced step. Dietary (gluten-free, kosher, vegetarian, vegan), lifestyle and accessibility first, then favourite categories: cuisine (Chinese, American, Mexican), food (BBQ, burgers, pizza), snacks and drinks ([Engadget, 2019](https://www.engadget.com/2019-08-27-yelp-personalized-search-results.html)) | Home screen and search reorder by the chosen categories (same article) | Dietary choice **highlights** places with many matching options; it is not a filter (same article) | Not public | A heart icon marks a match with a saved category (same article) |
| Google Maps | Settings, not onboarding: Food & drink preferences, i.e. dietary preferences, an "Interested" list and a "Less interested" list of food types ([Android Central, 2020](https://www.androidcentral.com/how-get-restaurant-recommendations-google-maps)). Today's help page lists Search history, Timeline and device information as the inputs for "places you might like" ([Google Maps Help](https://support.google.com/maps/answer/6289989)) | 2018: a "For you" tab and a "Your match" rating that needed location history ([Fortune, 2018](https://fortune.com/2018/06/26/personalized-recommendations-google-maps/)) | "Less interested" cuisines | Not public | 2020: an 83 % match explained "because it's similar to" a place in the user's starred list and an inferred interest in New American food ([Android Central, 2020](https://www.androidcentral.com/how-get-restaurant-recommendations-google-maps)). Whether this still exists: **could not verify** |
| Uber Eats | None found | 2017: "a personalized feed" and per-restaurant dish recommendations "based on how you use the app" ([Uber Newsroom, 2017](https://www.uber.com/newsroom/ubereats-personalization)). Recent engineering: near-real-time features helped "cold-start users with little to no historical data" ([Uber Engineering](https://www.uber.com/blog/next-gen-restaurant-recommendation/)) | Allergy notes are **requests**; a merchant may be "unable to accommodate" ([Uber Newsroom, 2024](https://www.uber.com/newsroom/introducing-new-features-for-consumers-with-food-allergies)) | Not public | Not public |
| DoorDash | None found | Since Sep 2025, the top of the homepage shows AI-curated picks based on past orders, cravings and dietary needs ([DoorDash, 2025](https://about.doordash.com/en-us/news/smarter-ways-for-consumers-to-explore); [TechCrunch, 2025](https://techcrunch.com/2025/09/30/doordash-rolls-out-creator-program-for-short-form-videos-adds-new-app-features-and-dine-in-rewards)). Short creator videos let people "preview dishes before they order" (DoorDash, 2025) | AI menu tags (vegetarian, high-protein) to filter (same) | Previewing a dish by video lowers the risk of the unknown (same) | Not public |
| Meituan / Dianping | None found | Listing: hotspots, "internet-famous" places, long-established brands, street vendors ([App Store](https://apps.apple.com/app/dianping/id351091731)). Meituan's food-delivery recommender selects past behaviour by context ([arXiv 2403.12566](https://arxiv.org/abs/2403.12566)). Cold start for new users: original Meituan sources **could not be opened** (round 1 cites a secondary summary) | Not public | A Meituan homepage "novelty" programme is reported only in a secondary summary we could not open: **could not verify** | Not public |
| Tabelog | None found | Scores are weighted user ratings. Regular reviewers with "extensive dining experience" weigh more, and scores "do not reflect the absolute or conclusive quality" ([Tabelog help](https://tabelog.com/en/help/score)) | n/a | n/a | The score method is described in prose; the exact formula is not public |
| Deliveroo | **Could not verify**: no Deliveroo source opened (the related Delivery Hero post refused automated fetch) | — | — | — | — |

### 2.3 Food discovery and "Tinder for food" apps

| Product | What onboarding asks | First feed | Dislikes | Unfamiliar or novel food | Explanations |
|---|---|---|---|---|---|
| Beli | Onboarding screens **could not verify**. Logging a place prompts "a series of comparisons" with places already ranked ([Taste, 2025](https://tastecooking.com/beli-invites-the-loneliest-generation-to-dine-out/)) | Recommendations grow as users rank more places; similar-taste users are linked ([Wikipedia](https://en.wikipedia.org/wiki/Beli_(app))) | Implicit, via low rankings | Users report the app "urges members to try new foods, cuisines, and neighborhoods" (Taste) | A predicted score and a friends' score per place ([Wikipedia](https://en.wikipedia.org/wiki/Beli_(app))); a "Taste Profile" view ([App Store](https://apps.apple.com/us/app/beli/id1478375386)) |
| TasteAtlas | Not an app with onboarding; a map-based encyclopedia of traditional dishes that leans on critics and professionals rather than user content ([Wikipedia](https://en.wikipedia.org/wiki/TasteAtlas)) | Editorial rankings | n/a | Unfamiliar dishes are the whole product: the map invites browsing by place | Editorial text per dish |
| Foodmood (2015) | Swipe "yum" or "yuk" on photos of nearby dishes ([City A.M., 2015](https://www.cityam.com/?p=389886)) | Learns from swipes | Swipe left | Not public | Not public |
| Tender (2015) | Swipe right to save a recipe, left to discard ([CTV News, 2015](https://www.ctvnews.ca/lifestyle/tinder-of-food-apps-lets-you-ogle-tap-then-swipe-left-or-right-1.2483205)) | Not public | Swipe left | Not public | Not public |
| Food-chaining apps (EatPal) | Built "for ARFID & extreme picky eating": tracks a child's safe foods, then builds "one small step at a time" ([App Store](https://apps.apple.com/app/id6762243166)). All such apps we found target parents, not adults | From current safe foods | Safe-food list | Core purpose | Not public |
| Food chaining method (reference, not an app) | — | — | Notice what the eater avoids (texture, temperature, colour) | Start from liked foods, add foods "similar in taste, texture, shape, or color", "offer one new food with a favorite food"; acceptance can take "up to 15 (or more) tries" ([Utah WIC handout](https://wic.utah.gov/wp-content/uploads/Food-chaining.pdf)) | — |

### 2.4 Taste-onboarding benchmarks outside food

| Product | What onboarding asks | First feed / cold start | Dislikes | Novelty | Explanations |
|---|---|---|---|---|---|
| Spotify | "Choose five or more artists you like" after first sign-in ([Spotify, 2018](https://newsroom.spotify.com/2018-08-27/5-things-free-users-need-to-be-taking-advantage-of-on-spotify/)). Later teardowns show "3 or more"; the current number **could not verify** | Picks seed playlists and Home; listening improves them (same) | Hide; exclude a track or playlist from the Taste Profile ([Spotify, 2026](https://newsroom.spotify.com/2026-09-23/taste-profile-shape-home-feed/)) | Since 2026, Taste Profile (beta) lets users type what they are curious about ("explore a new music genre or era") (same) | Home shelves have titles. Taste Profile shows "Spotify's brief interpretation of your taste" (same). Before it, users "often complained" recommendations did not reflect them ([TechCrunch, 2026](https://techcrunch.com/2026/03/13/spotify-will-let-you-edit-your-taste-profile-to-control-your-recommendations/)) |
| YouTube Music (research) | Adaptive artist picker: which artists are shown next depends on earlier picks and skips ([ICML 2023 workshop](https://icml.cc/virtual/2023/29091)) | Coarse preferences that "cover a user's tastes" under a "tight query budget" (same) | Non-selections count | — | — |
| Netflix | Optional: pick titles you like "to jump start" recommendations ([Netflix Help](https://help.netflix.com/en/node/100639)) | If skipped: "a diverse and popular set of titles". Behaviour "will supersede" the picks, and recent viewing weighs more (same) | "Not for me" rating (same) | Not described | Row choice and order are personalised; no per-row reason (same) |
| TikTok | "Select categories of interest, like pets or travel" ([TikTok, 2020](https://newsroom.tiktok.com/en-us/how-tiktok-recommends-videos-for-you/)) | If skipped: "a generalized feed of popular videos"; first likes and replays "initiate an early round" (same) | "Not Interested", hide creator or sound (same) | Diversifies to counter filter bubbles (same; round 1 §2) | "Why this video" lists reasons, including "popular content in your region" ([TikTok, 2022](https://newsroom.tiktok.com/learn-why-a-video-is-recommended-for-you?lang=en)) |
| Pinterest | Users "select the categories that interest them most" ([Appcues GoodUX](https://goodux.appcues.com/blog/pinterests-value-driven-onboarding-flow), screenshots dated 2017) | So they "can start seeing pins that interest them right away" (same). Feed method: Pinterest Engineering posts **could not be opened** | — | — | — |
| Duolingo | Optional placement test that "starts out very simple" and gets harder with correct answers. It is meant to be quick, not to "feel like you're taking a long exam" ([Duolingo blog, 2018](https://blog.duolingo.com/partial-credit-improvements-to-duolingos-placement-test/)) | Starts the learner at the right level | — | Adaptive difficulty is the novelty control | — |

## 3. Comparison matrix

Legend: ✓ yes (sourced) · ~ partly or soft · ✗ no · ? not public or could not verify.

| Product | Onboarding inputs | Cold-start method (public) | Handles dislikes | Handles unfamiliar / novel | Explains picks |
|---|---|---|---|---|---|
| Yummly (offline) | Diet, allergies, disliked ingredients, cuisines | Explicit profile | ✓ ingredient filter | ? | ? |
| Samsung Food | Cuisines, ingredients, allergens, diet, skill | Explicit profile → weekly plan | ✓ allergen avoid + dislike list | ~ fusion recipes | ? |
| Mealime (closing) | Plan type, allergies, dislikes | Filtered pool | ✓ hard filter | ? | ? |
| Allrecipes | none (no app) | — | ~ search exclude | ? | ? |
| Tasty | Diet, allergies, avoided ingredients | Filtered pool + seasonal | ✓ filter | ? | ~ AI assistant |
| Cookpad | none found | Follow graph; popular-first (Premium search) | ~ filters | ? | ✗ |
| Xiachufang | none found | Seasonal + most-cooked lists | ? | ? | ? |
| HelloFresh | Plan type | Preference boost; auto-select | ~ boost | ? | ? |
| Paprika | none | User's own recipes | n/a | n/a | n/a |
| Kitchen Stories | Diet + **favourite dishes** | Algorithmic feed + context | ✓ diet | ~ "comfort zone" goal | ? |
| NYT Cooking | none found | Editorial collections | ~ search filters | ? | ✗ |
| Yelp | Diet, lifestyle, cuisines | Category reorder | ~ boost only | ? | ~ heart marker |
| Google Maps | Diet, liked and less-liked food types (settings) | Activity + preferences | ✓ "Less interested" | ? | ✓ "similar to your starred X" (2020) |
| Uber Eats | none found | Behaviour; real-time features | ~ allergy request | ? | ? |
| DoorDash | none found | Past orders, dietary needs, time | ~ tags | ~ dish preview video | ? |
| Meituan / Dianping | none found | Context-based behaviour; cold start ? | ? | ? (secondary only) | ? |
| Tabelog | none | Weighted ratings | n/a | n/a | ~ method in prose |
| Beli | ? | Ranking comparisons → similar users | ~ low rank | ~ social nudge | ✓ predicted score |
| TasteAtlas | none | Editorial | n/a | ✓ by design | ✓ editorial |
| Food chaining / EatPal | Safe foods | From safe foods | ✓ | ✓ similarity steps | ? |
| Spotify | ≥ 3–5 artists | Picks → listening | ✓ hide / exclude | ✓ typed curiosity (2026) | ✓ shelf titles, profile view |
| Netflix | Optional titles | **Popular + diverse** if skipped | ✓ Not for me | ? | ✗ per row |
| TikTok | Optional categories | **Popular** if skipped | ✓ Not Interested | ✓ diversity rule | ✓ "Why this video" |
| Pinterest | Categories | From categories | ? | ? | ? |
| Duolingo | Optional adaptive test | Placement | n/a | ✓ adaptive difficulty | ~ |

## 4. Patterns

### 4.1 What consistently works

1. **Short and optional, with a safe fallback.** Netflix and TikTok make the taste step optional and fall back to
   popular, diverse items. Duolingo makes its test quick on purpose. Yelp asks from the home screen instead of
   blocking.
2. **The first answers are a prior that behaviour quickly replaces.** Netflix says engagement "will supersede" the
   picks. TikTok's "first set of likes … will initiate an early round". Spotify says recommendations improve "the
   more you listen". The first batch is a probe, not a verdict.
3. **Concrete items beat abstract categories when the domain is wide.** Spotify, Netflix and YouTube Music ask for
   items, not genres. The YouTube Music work says why: users' tastes are diverse and the question budget is tight, so
   you ask about items that cover the space. Our three favourite dishes follow this pattern; most food apps do not.
4. **Hard constraints first, as their own step.** Every food app that personalises asks about diets and allergies.
5. **Anchor the explanation on something the user owns.** Google Maps: "similar to [a place you starred]". TikTok:
   "content you watch, like or share". Food chaining makes the same move in practice: offer the new food *with* a
   favourite.
6. **Novelty is a dose next to the familiar, not a separate mode.** Food chaining takes small steps from liked foods.
   Kitchen Stories frames novelty relative to "preferences and cooking level". Food delivery behaviour is mostly
   repeat orders: [Li et al. 2024](https://arxiv.org/abs/2402.14440) find repeats "prevalent for both users and
   stores", so exploration is the minority case.

### 4.2 What users complain about (paraphrased from public reviews and press)

- **Forced comparisons between unlike things.** Beli reviewers say ranking an ice-cream shop against a steakhouse, or
  Korean barbecue against a brunch spot, is "apples and oranges". They ask to compare only within a cuisine or
  occasion and to be able to opt out ([App Store reviews](https://apps.apple.com/us/app/beli/id1478375386?see-all=reviews), [justuseapp summary](https://justuseapp.com/en/app/1478375386/beli/reviews)).
- **A feed you cannot read or steer.** A Cookpad reviewer says most of their feed is in a language they do not speak,
  with no way to set feed preferences ([App Store](https://apps.apple.com/us/app/cookpad-recipes-homemade-food/id585332633)).
- **A hidden taste model.** Spotify users "often complained" that recommendations did not reflect them, partly
  because the profile was hidden and polluted by other listeners ([TechCrunch, 2026](https://techcrunch.com/2026/03/13/spotify-will-let-you-edit-your-taste-profile-to-control-your-recommendations/)).
- **Too much setup before value.** A Samsung Food reviewer says meal planning takes time and asks for "likes,
  dislikes" input that then recommends meals, naming a competitor that does this ([App Store](https://apps.apple.com/us/app/samsung-food-meal-planner/id1133637674)).
- **Recommendations that just repeat where you have been.** A Beli reviewer says they mostly see places they have
  already been (justuseapp summary).
- **Soft dietary handling.** Not a review, but by design: Yelp highlights rather than filters, and Uber Eats allergy
  notes are requests. A user with a strict rule must still check.

### 4.3 Gaps Flavor Hunter can own

| Gap | Who comes closest | What we already have |
|---|---|---|
| Dish-level picks (not restaurants, not recipes) across every cuisine, with the native name | TasteAtlas (editorial, no personalisation) | Catalog + native names (PRD §6.9) |
| A guaranteed taste of home in every batch | none found | AC-02-11 |
| Strict dietary safety, with unknown composition hidden | Mealime/Tasty filter on ingredient tags; nobody hides unknowns | AC-02-07, feature 07 |
| Familiarity as a separate signal from liking ("had it" vs "loved it") | Beli logs visits; nobody asks it at onboarding | Not yet: "Not for me" conflates "dislike" and "don't know it" |
| A new dish explained as a cousin of the user's own favourite | Google Maps 2020 for restaurants (with a percentage) | Template reason AC-02-18 (not anchored on a favourite yet) |
| Steering by food, no sliders | Spotify 2026 uses typed notes (a control) | PRD §6.3 |

## 5. What 3 favourites + home region can and cannot tell us

| Signal | What it tells us | What it cannot tell us |
|---|---|---|
| Home region(s) | A cuisine the user knows deeply; a flavour prior (region priors) | Whether they *like* everything from home; what else they know |
| 3 favourite dishes | Taste direction on the 17 dimensions; up to 3 more cuisines the user has evidently eaten | Breadth: three items cover a small part of a diverse taste (the YouTube Music point); travel history; dislikes |
| Dietary rules + heat | Hard limits (safety) | Openness to the unfamiliar |
| Nothing at all | — | Where the user lives and eats today (the restaurant layer is out of scope) |

So the "known cuisines" set at first session is **home ∪ favourites' cuisine regions**: 1 to 4 regions, sometimes
fewer, because favourites often come from home. Everything else is unknown, not disliked. No competitor solves this
better at onboarding. They either ask for categories (coarse, and in our case a control that PRD §6.3 rules out) or
lean on popularity.

**Fame as a "have you likely seen it" proxy.** Netflix and TikTok use popularity exactly when they know nothing. Our
round-1 data show that raw Wikidata fame is biased between cuisine regions: 57 % coverage, and median sitelinks per
region range from 4 to 27. Raw fame would therefore tilt the first batch towards well-documented cuisines and break
PRD §6.8. The fair version is a **within-region percentile** (how known a dish is compared with other dishes from the
same cuisine region), used only to choose among candidates the portfolio has already admitted. The dish-level
"Easy to find" availability field (AC-02-16) is not a fair familiarity proxy either: it describes one country's
restaurants, and using it would mean a per-place rule.

## 6. Implications for Flavor Hunter

Each recommendation names its evaluation, with criteria fixed before any result. "Replay" means the deterministic
replay over the 34 synthetic personas and seeds already used in round 1 (E1–E3).

### 6.1 First batch: adopt the portfolio, as constraints on one ranking

The coordinator's portfolio matches the cross-product evidence: a safe fallback, the familiar first, novelty next to
a favourite. Implement it as **slot constraints on the existing `rankToday` scores**, not as separate rankers, so
eligibility, the home guarantee and alternation stay in one place. Session 1 only, for the 6 picks:

| Slot | Count | Admission rule (all place-free) | Reason template anchor |
|---|---|---|---|
| Taste of home | 1–2 | As AC-02-11 | Home |
| Familiar neighbour | 2 | Cuisine region ∈ known set (home ∪ favourites' regions), *or* within-region fame percentile ≥ P (default 80); ranked by taste fit | The nearest favourite |
| Bridge | 1 | Cuisine region ∉ known set, **and** taste distance to the nearest favourite ≤ D (default: the 25th percentile of favourite-to-catalog distances); ranked by that distance | "If you like {favourite}, this is its cousin from {place}" |
| Top score | 1 | Plain taste fit | Flavour words |
| All slots | — | Challenge level ≤ 1 (round 1 §6.3); eligibility unchanged | — |

If a slot has no candidate, it falls back to the next slot down (bridge → familiar neighbour → top score). The
template stays within AC-02-19: no score, no percentage, no "exotic".

**Evaluation (replay, written before results).** Pass only if all hold:

| Check | Pass criterion |
|---|---|
| P1 Safety | 0 ineligible picks (a rule, so exactly 0) |
| P2 Home | 100 % of sets with an eligible home dish keep a home pick |
| P3 Challenge | 0 picks with challenge level ≥ 2 in session 1 |
| P4 Bridge validity | ≥ 90 % of personas get a bridge whose nearest-favourite distance ≤ D; the rest fall back as specified |
| P5 Culture coverage | Over the persona set, no cuisine region's share of familiar-neighbour picks falls below 0.5 × its share of eligible dishes **among regions in that persona's known set**. The fame percentile must not concentrate picks on a few regions |
| P6 Accuracy cost | In the rating study (would-try, uneaten dishes), portfolio − plain top-6 NDCG@6: 95 % CI lower bound > −0.05 (the plan's MUI). A win is not required |

### 6.2 The bridge reason: test it with people before shipping

Google Maps and food chaining both anchor the new item on a liked one. Whether *our* distance makes a believable
"cousin" is an empirical question. **Test:** in the next annotation round, raters see (favourite, bridge dish,
reason) pairs and answer "Is this a fair 'if you like X, try Y'?" **Criterion:** ship the anchored template only if
the share of "yes" has a 95 % Wilson lower bound ≥ 0.70 over ≥ 60 pairs and two raters agree with κ ≥ 0.4. Otherwise
use the generic AC-02-18 template for bridges.

### 6.3 Optional "tap the dishes you've had" step: keep it off, with a trigger written now

No product we found asks for familiarity at onboarding. The closest benchmarks (Netflix, Duolingo) show that such a
step works when it is **optional, short and falls back safely**. The Beli complaints show it must **not** force
comparisons. Default: **not added** (matches the coordinator's proposal).

**Trigger, measured on the first ≥ 30 users who finish onboarding** (events already defined in features 01 and 02):
add the step if the **first-session rejection rate of non-home picks** (Not for me + swap away, out of non-home picks
shown) exceeds the same rate on home picks by ≥ 15 percentage points, with a 95 % CI on the difference that
excludes 0. Then a missing familiarity signal is the likely cause and the step is worth its friction. If the
difference is smaller, or its CI includes 0, do not add it.

**If added (spec sketch for the owner, not a PRD change):** one optional screen after the favourites; 8 dishes, at
most one per cuisine region, chosen by a place-free rule (highest within-region fame among eligible mains, rotated
per user); multi-select "I've had it", **no rating and no comparison**; Skip always visible. "Had it" only adds the
dish's region to the known set. It is not a taste signal, so it cannot move the profile (PRD §6.3 stays intact).

### 6.4 Measure the difference between "don't know it" and "don't like it" without new UI

Competitors fold both into one negative signal, and so do we ("Not for me"). Before adding any control, log a proxy:
opening the dish detail sheet before acting on a non-home pick is a sign of unfamiliarity. **Criterion:** if, among
the first 30 users, detail-open rates on bridge picks exceed those on familiar neighbours by ≥ 10 points (CI
excluding 0), the bridge reason needs more help (a one-line "what it is" in the reason). Otherwise no change. This
only adds an analytics property to existing events and needs owner sign-off under feature 11.

### 6.5 Let behaviour supersede onboarding quickly

Netflix and TikTok both state that engagement overrides the initial picks. Our favourites are "strong positive
signals" (AC-01-21) with no stated decay. **Recommendation:** after session 1, drop the portfolio constraints except
the home guarantee and the challenge rules from round 1, and let the profile update from swipes and Eat this as
designed. **Evaluation:** the replay shows the known-set constraint is inactive from session 2 (a rule check:
exactly 0 constrained slots).

### 6.6 Keep what is already stricter than the market

Hard dietary filters with unknown composition hidden (feature 07) are stricter than every product reviewed (§4.2).
Do not add a "Less interested in cuisine X" picker like Google Maps or Yelp. It would be a control (PRD §6.3), and
per-cuisine rejection at onboarding works against §6.8. Ingredient skips (AC-01-17) already cover the "dislikes"
pattern the recipe apps use.

### 6.7 Open decisions for the owner (defaults in brackets)

1. Adopt the session-1 portfolio as slot constraints (§6.1)? [Yes]
2. Familiar-neighbour fame threshold P and bridge distance D? [P = 80th within-region percentile; D = 25th percentile of favourite-to-catalog distance; tuned on replay only]
3. Anchored "cousin" reason, gated on the annotation test (§6.2)? [Yes]
4. "Tap dishes you've had" step? [Off; add only if the §6.3 trigger fires]
5. Log detail-open-before-action as an unfamiliarity proxy (§6.4)? [Yes, with a feature 11 change]

## References

All pages opened on 2026-12-20. Pages that refused automated access are not listed as sources.

**Recipe and meal planning**
- Food Fun Family, "How to use Yummly": https://foodfunfamily.com/how-to-use-yummly
- Wikipedia, "Yummly": https://en.wikipedia.org/wiki/Yummly
- Samsung US support, Family Hub Meal Planner (Samsung Food): https://www.samsung.com/us/support/answer/ANS10006833/
- Samsung Food, App Store listing and reviews: https://apps.apple.com/us/app/samsung-food-meal-planner/id1133637674
- Android Central, "Samsung Food is AI-driven…" (30 Aug 2023): https://www.androidcentral.com/apps-software/samsung-food-app-launch
- Mealime homepage (shutdown notice, sample plans): https://www.mealime.com/
- Wikipedia, "Allrecipes": https://en.wikipedia.org/wiki/Allrecipes
- Tasty, App Store listing: https://apps.apple.com/us/app/tasty/id1217456898
- Cookpad, "Getting started on Cookpad": https://blog.cookpad.com/uk/getting-started-on-cookpad
- Cookpad, App Store listing and reviews: https://apps.apple.com/us/app/cookpad-recipes-homemade-food/id585332633
- Xiachufang, App Store (China) listing: https://apps.apple.com/cn/app/id460979760
- HelloFresh, Menus and plans: https://www.hellofresh.com/about/menus-and-plans
- NBC Select, HelloFresh review (3 Sep 2026): https://www.nbcnews.com/select/shopping/hello-fresh-review-rcna166215
- Paprika Recipe Manager homepage: https://paprikaapp.com/
- Kitchen Stories Business, personalised relaunch (5 Oct 2022): https://business.kitchenstories.com/en/post/kitchen-stories-serviert-personalisierte-user-experience-in-neuem-brand-design
- NYT Cooking, App Store listing: https://apps.apple.com/us/app/nyt-cooking/id911422904

**Restaurant and delivery**
- Engadget, "Yelp adds personalized search results" (27 Aug 2019): https://www.engadget.com/2019-08-27-yelp-personalized-search-results.html
- Android Central, "How to get restaurant recommendations in Google Maps" (2 Mar 2020): https://www.androidcentral.com/how-get-restaurant-recommendations-google-maps
- Fortune, Google Maps personalised recommendations (26 Jun 2018): https://fortune.com/2018/06/26/personalized-recommendations-google-maps/
- Google Maps Help, "See places you might like in Maps": https://support.google.com/maps/answer/6289989
- Uber Newsroom, Uber Eats personalisation (9 Nov 2017): https://www.uber.com/newsroom/ubereats-personalization
- Uber Newsroom, allergy features (28 May 2024): https://www.uber.com/newsroom/introducing-new-features-for-consumers-with-food-allergies
- Uber Engineering, next-gen restaurant recommendation: https://www.uber.com/blog/next-gen-restaurant-recommendation/
- DoorDash, "Introducing Smarter, More Personalized Ways to Explore" (30 Sep 2025): https://about.doordash.com/en-us/news/smarter-ways-for-consumers-to-explore
- TechCrunch, DoorDash app features (30 Sep 2025): https://techcrunch.com/2025/09/30/doordash-rolls-out-creator-program-for-short-form-videos-adds-new-app-features-and-dine-in-rewards
- Dianping, App Store listing: https://apps.apple.com/app/dianping/id351091731
- Context-based Fast Recommendation Strategy, Meituan Waimai (arXiv 2403.12566): https://arxiv.org/abs/2403.12566
- Li et al., "Recommender for Its Purpose: Repeat and Exploration in Food Delivery Recommendations" (arXiv 2402.14440): https://arxiv.org/abs/2402.14440
- Tabelog, "Ratings and Rankings": https://tabelog.com/en/help/score

**Discovery and swipe apps**
- Wikipedia, "Beli (app)": https://en.wikipedia.org/wiki/Beli_(app)
- Beli, App Store listing: https://apps.apple.com/us/app/beli/id1478375386
- Beli, App Store reviews: https://apps.apple.com/us/app/beli/id1478375386?see-all=reviews
- justuseapp, Beli review summary: https://justuseapp.com/en/app/1478375386/beli/reviews
- Taste, "Beli invites the loneliest generation to dine out" (24 Jun 2025): https://tastecooking.com/beli-invites-the-loneliest-generation-to-dine-out/
- Wikipedia, "TasteAtlas": https://en.wikipedia.org/wiki/TasteAtlas
- City A.M., Foodmood (16 Sep 2015): https://www.cityam.com/?p=389886
- CTV News, Tender (23 Jul 2015): https://www.ctvnews.ca/lifestyle/tinder-of-food-apps-lets-you-ogle-tap-then-swipe-left-or-right-1.2483205
- EatPal, App Store listing: https://apps.apple.com/app/id6762243166
- Utah WIC, "Food chaining: help kids try new foods" (PDF): https://wic.utah.gov/wp-content/uploads/Food-chaining.pdf

**Taste-onboarding benchmarks**
- Spotify Newsroom, "5 things free users…" (27 Aug 2018): https://newsroom.spotify.com/2018-08-27/5-things-free-users-need-to-be-taking-advantage-of-on-spotify/
- Spotify Newsroom, Taste Profile (23 Sep 2026): https://newsroom.spotify.com/2026-09-23/taste-profile-shape-home-feed/
- TechCrunch, Spotify Taste Profile editing (13 Mar 2026): https://techcrunch.com/2026/03/13/spotify-will-let-you-edit-your-taste-profile-to-control-your-recommendations/
- Meshi et al., "Preference Elicitation for Music Recommendations", ICML 2023 workshop: https://icml.cc/virtual/2023/29091
- Netflix Help, "How Netflix's Recommendations System Works": https://help.netflix.com/en/node/100639
- TikTok Newsroom, "How TikTok recommends videos #ForYou" (18 Jun 2020): https://newsroom.tiktok.com/en-us/how-tiktok-recommends-videos-for-you/
- TikTok Newsroom, "Learn why a video is recommended For You" (20 Dec 2022): https://newsroom.tiktok.com/learn-why-a-video-is-recommended-for-you?lang=en
- Appcues GoodUX, Pinterest onboarding: https://goodux.appcues.com/blog/pinterests-value-driven-onboarding-flow
- Duolingo blog, placement test (14 Sep 2018): https://blog.duolingo.com/partial-credit-improvements-to-duolingos-placement-test/

**Could not open (not used as evidence):** Mealime support articles (TLS error); Delivery Hero tech blog and DoorDash
engineering blog (403); Pinterest Engineering on Medium (403); Spotify Community threads (TLS error); Trusted
Reviews on Google Maps matching (530); Food Network on Beli (403); Meituan novelty write-up on besthub.dev (403).
