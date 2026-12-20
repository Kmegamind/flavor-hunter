# Literature review: cold start, food recommenders, food psychology, exploration and trust

Date: 2026-12-20 · Status: **research input for the recommendation decision; nothing here is decided until the owner
signs it in `docs/decisions.md`** · Companion to `docs/research/2026-12-20-recommendation-rules.md` (round 1) ·
Serves: PRD §6.3, §6.6, §6.7, §6.8, AC-01-21, AC-02-04 to AC-02-11, AC-03-03, AC-11-24 to AC-11-28 · No code, live
database or LLM call was used.

## Summary

- **Question:** how safe and accurate can the very first Today batch be, when all we know is a home region, three favourite dishes, dietary rules and heat?
- **Method:** 46 sources opened (full text or publisher abstract), mostly peer-reviewed and highly cited, across five areas (§0). Strength is graded in the evidence table (§6).
- **Three favourites are enough to beat a non-personal list, but only just.** In movie data, the best algorithm needed 2 to 4 ratings to beat a popularity baseline. Two well-chosen questions improved a restaurant-style recommender by 25 %.
- **They say little about what the user has eaten.** Familiarity and taste are different variables. Unfamiliar food mainly lowers *willingness to try*; liking after tasting differs much less.
- **Neophobia belongs to the person** (10-item scale, n = 1,083 replication), not to a place, and it tracks how many foods someone has already tried.
- **The "bridge" idea has direct support.** A familiar flavour on a novel food raised willingness to taste it in adults and children. Good-tasting first novel foods made later novel foods more acceptable.
- **The bridge also has a known failure mode.** A familiar carrier with a *visible* unusual animal element was rated worse than either alone (n = 428). So a bridge must be familiar in flavour and format, and low on the challenge scale.
- **First impressions are fragile.** People lose trust in an algorithm faster than in a person after the same mistake, and new users may abandon a system that disappoints at once.
- **Popularity is a fair proxy for "have you seen it", but a poor signal of personal taste, and it is unequal across groups.** Use it only within a cuisine and only as a tie-break.
- **Verdict on the coordinator's proposal:** the portfolio first batch, the bridge slot and "no challenge level ≥ 2 in the first batch" are all consistent with the evidence. No study tests the exact combination; §8 gives nine checks with pass criteria written now.

## 0. Method

- **Search.** Web search and direct reads of arXiv, publisher, repository and Europe PMC / OpenAlex records, 2026-12-20.
  Seed papers named in the brief were followed by citation chaining.
- **Inclusion.** A source is cited only if its full text or its publisher abstract was opened. Claims that only a
  secondary summary supported were dropped (for example Golbandi's tree results beyond the abstract, Kaminskas and
  Bridge, Tintarev and Masthoff, and Bornstein's mere-exposure meta-analysis).
- **Preference.** Peer-reviewed, highly cited and recent where possible. Food psychology classics from the 1990s are
  kept because no newer work replaces them. Recent work (2018–2025) is used where it exists.
- **Grading** (evidence table, §6):
  - **Strong:** replicated in 3 or more independent studies, or a randomised trial or meta-analysis, in a setting close to ours.
  - **Moderate:** one well-designed experiment, or several consistent studies in another domain or population.
  - **Weak:** a single small or qualitative study, simulation only, or an inference across domains.
- **Limits.** Many food psychology samples are small, student or child samples, and many are from one or two
  countries. Most recommender evidence is from movies or news, not food. The "place-free" rule of PRD §6.8 is kept:
  study samples are described, but no rule in §8 names a place.

## 1. Cold start and preference elicitation from very few items

**Rashid et al. 2002, "Getting to know you"** ([PDF](https://files.grouplens.org/papers/voi-final.pdf), IUI).
Method: offline replay plus a live sign-up experiment with 351 new MovieLens users, comparing which movies to ask about.
Finding: users needed on average 1.9 pages of ten movies with the **popularity** strategy and 2.3 with an item-item
personalised one, against 4.0 for popularity × entropy and 7.0 for the old random-like method. Popularity × entropy
gave better accuracy for the same number of items shown. Random and pure entropy performed poorly because users had not
seen the items. Relevance: well-known items are the ones a new user can answer about, but they carry less
information. This is the core trade-off behind the optional "tap the dishes you've had" step.

**Kluver and Konstan 2014, "Evaluating recommender behavior for new users"** (RecSys; [abstract via OpenAlex](https://api.openalex.org/works/doi:10.1145/2645710.2645742), [authors' summary](https://grouplens.org/blog/recommending-for-new-users-is-surprisingly-difficult/)).
Method: MovieLens users artificially limited to a few ratings (results reported up to 19), 3 algorithm families, 11 metrics. Finding: for the first
few ratings a non-personal baseline beats common collaborative filtering. The best algorithm needed 2–3 ratings to
beat the average-rating baseline and at least 4 to beat the user-adjusted average. Item-item still trailed the baseline
at 19 ratings. Relevance: **three favourites put us right at the threshold** where personalisation starts to pay off.
Our engine is content-based (flavour vectors), not collaborative, so it should do better with few signals, but the
paper is a warning that "personal" is not automatically better than "safe" at n = 3.

**Golbandi, Koren and Lempel 2011, "Adaptive bootstrapping of recommender systems using decision trees"** (WSDM;
[abstract via OpenAlex](https://api.openalex.org/works/doi:10.1145/1935826.1935910)).
Method: an adaptive interview whose next question depends on earlier answers, tested on a movie service. Finding: the
abstract says that hard-to-profile new users "judge the unfamiliar system by its ability to immediately provide them
with satisfying recommendations, and may quickly abandon the system when disappointed". Tree-based interviews beat
earlier approaches. Relevance: the first batch is the product's first impression.

**Christakopoulou, Radlinski and Hofmann 2016, "Towards conversational recommender systems"** (KDD;
[MSR page](https://www.microsoft.com/en-us/research/publication/towards-conversational-recommender-systems/)).
Method: a latent-factor model that chooses which questions to ask a new user, restaurants as the motivating case,
synthetic and user-study data. Finding: **+25 % over a static model after only 2 questions**. Starting from offline
embeddings helped a lot, and bandit-style explore–exploit question choice helped. Relevance: a few answers are worth
a lot when the item space is already well embedded, as our flavour space is.

**Sepliarskaia et al. 2018, "Preference elicitation as an optimization problem"** (RecSys;
[PDF](https://pure.uva.nl/ws/files/64494156/3240323.3240352.pdf)).
Method: a static questionnaire of relative ("A or B?") questions chosen to be minimal and diverse in latent space.
Finding: up to **3× shorter questionnaires** for the same quality, and better than dynamically generated questions.
Relevance: if we ever add an onboarding question, a few diverse pairwise food choices beat a long list. Steering with
food, not controls (PRD §6.3), is consistent with this.

**Graus and Willemsen 2015, "Improving the user experience during cold start through choice-based preference
elicitation"** (RecSys; [abstract via OpenAlex](https://api.openalex.org/works/doi:10.1145/2792838.2799681)).
Method: choice-based narrowing from a diverse set versus a rating interface. Finding: the choice interface needed
**less effort and gave more satisfying recommendations**. Relevance: supports "tap the ones you've had" as a light
choice task rather than ratings, if it is ever added.

**Lee et al. 2019, "MeLU: meta-learned user preference estimator for cold-start recommendation"** (KDD;
[arXiv:1908.00413](https://arxiv.org/abs/1908.00413)).
Method: meta-learning that adapts to a new user from a few items. An A/B user study (n = 84) compared asking about 20
popular movies with asking about 20 "distinguishing" movies. Finding: users recognised about half the popular items
(10.9 of 20) and a quarter of the distinguishing ones (5.3). Yet recommendations after the distinguishing set were
better: 4.28 versus 3.29 movies chosen, mean rating 4.29 versus 3.94, nDCG@1 0.37 versus 0.28. MAE dropped by at least
5.92 % on two benchmarks. Relevance: **easy-to-answer popular items are less informative**. Three favourites the user
chose themselves are probably more informative than eight famous dishes we pick.

**Elahi, Ricci and Rubens 2016, "A survey of active learning in collaborative filtering recommender systems"**
(Computer Science Review 20; [record](https://bia.unibz.it/esploro/outputs/journalArticle/A-survey-of-active-learning-in/991006479696201241)).
Method: survey that classifies elicitation strategies by personalisation and hybridisation. Finding: the abstract
compares strategies and gives guidelines, without a single winner. Relevance: background; no strategy is best for
every goal, which matches Rashid's effort-versus-accuracy trade-off.

**Vartak et al. 2017, "A meta-learning perspective on cold-start recommendations for items"** (NeurIPS;
[PDF](https://proceedings.neurips.cc/paper/2017/file/51e6d6e679953c6311757004d8cbbba9-Paper.pdf)).
Method: meta-learned classifiers for new items, tested on Tweet recommendation. Finding: beats matrix factorisation
for items with no history. Relevance: low for v1. It matters later if new dishes arrive faster than they collect signals.

**Zhang et al. 2025, "Cold-start recommendation towards the era of large language models"** (survey;
[arXiv:2501.01945](https://arxiv.org/abs/2501.01945)).
Method: survey that organises cold-start work by the knowledge source: content, graph, domain, then LLM world
knowledge. Finding: LLMs are framed as a source of item and user knowledge when interactions are scarce. Relevance:
backs our existing approach of LLM-drafted flavour labels with human spot checks. It does not justify LLM ranking at
cold start, and prompts must still carry no personal data (CLAUDE.md).

## 2. Food recommender systems and cuisine similarity

**Trattner and Elsweiler 2017, "Food recommender systems: important contributions, challenges and future research
directions"** ([arXiv:1711.02760](https://arxiv.org/abs/1711.02760)).
Finding: "the problems of scarcity of user feedback, illustrated by the cold-start problem … has not been directly
addressed in the food recommender systems literature". Evaluation has been "almost offline", novelty and serendipity are
"yet to be studied", and explanations are "at best, implemented in a superficial way". Relevance: our first-session
problem has **no food-specific precedent**, so we borrow from other domains and from food psychology, and must test it ourselves.

**Min et al. 2019, "A survey on food computing"** ([arXiv:1808.07202](https://arxiv.org/abs/1808.07202)) and
**Min, Jiang and Jain 2019 (preprint), "Food recommendation: framework, existing solutions and challenges"** (IEEE TMM;
[arXiv:1905.06269](https://arxiv.org/abs/1905.06269)).
Finding: food preference depends on context, culture, health and "cultural familiarity". The survey proposes a unified
framework but no benchmark for first-session acceptability. Relevance: confirms that familiarity is a first-class
variable in food, separate from flavour.

**Freyne and Berkovsky 2010, "Intelligent food planning: personalized recipe recommendation"** (IUI;
[PDF](https://shlomo-berkovsky.github.io/files/pdf/IUI10b.pdf)).
Method: break recipes down into ingredients and transfer ratings from recipes to ingredients. Finding: collaborative
filtering on recipes did worst (the recipe matrix was 17 % filled). Ingredient-transferred strategies improved accuracy
by 25–28 % relative to direct food ratings. Relevance: with sparse data, **reasoning on components** (ingredients,
flavours) beats reasoning on whole dishes. This supports our flavour-vector approach for three favourites.

**Teng, Lin and Adamic 2012, "Recipe recommendation using ingredient networks"** (WebSci;
[arXiv:1111.3919](https://arxiv.org/abs/1111.3919)).
Method: 46,000+ recipes and about 2 million reviews; ingredient complement and substitute networks. Finding: rating
prediction accuracy 0.792, and 84 % of the predictive power came from the ingredient networks. Relevance: dish
similarity built from ingredients is meaningful to eaters. This supports defining a "bridge" by shared ingredients and
flavours, not by place.

**Ahn et al. 2011, "Flavor network and the principles of food pairing"** (Scientific Reports;
[arXiv:1111.6074](https://arxiv.org/abs/1111.6074)).
Method: 56,498 recipes and the flavour compounds of 381 ingredients. Finding: some cuisine groups pair ingredients
that share compounds; others avoid them. A small set of frequent ingredients drives this: removing only 13 (or 5) of them
makes the effect statistically insignificant. Relevance: **chemical compound sharing is not a universal predictor of liking**. Our flavour
similarity should stay at the level of taste dimensions and ingredients, not compound chemistry.

**Jain, Rakhi and Bagler 2015, "Analysis of food pairing in regional cuisines of India"** (PLOS ONE;
[arXiv:1505.00890](https://arxiv.org/abs/1505.00890)).
Finding: all eight regional cuisines studied show negative food pairing. Spices push it negative and dairy positive.
Relevance: replicates Ahn's point that pairing principles differ by cuisine, so a single "good combination" rule would
favour some cuisines over others (PRD §6.8).

**Sajadmanesh et al. 2017, "Kissing cuisines: exploring worldwide culinary habits on the web"** (WWW Companion;
[arXiv:1610.08469](https://arxiv.org/abs/1610.08469)).
Method: about 157,000 recipes from more than 200 cuisines. Cuisine similarity = 1 − Jensen–Shannon divergence between
ingredient distributions, computed over 82 cuisines with 100 or more recipes. Finding: cuisines cluster with their
neighbours ("strong similarities between cuisines in neighboring countries"), and migration links cuisines across
continents. Relevance: **a data-driven, place-free measure of which cuisines are close** to the ones a user knows. It is
computed the same way for every cuisine from our own catalog, so no place is special-cased.

**Elsweiler, Trattner and Harvey 2017, "Exploiting food choice biases for healthier recipe recommendation"** (SIGIR;
[PDF](https://eprints.whiterose.ac.uk/id/eprint/165585/1/SIGIR2017%20-%20Morgan%20A%20Harvey.pdf)).
Method: three user studies (n = 107, 111, 138). Finding: low-level image features and metadata predicted which of two
recipes people preferred, and "recipe choices are often visually driven". Relevance: **the photo is part of the risk**.
A dish that is safe in flavour can still be rejected on sight. This supports the visibility criteria in the challenge
rubric.

**Starke et al. 2024, "'Tell me why': using natural language justifications in a recipe recommender system to support
healthier food choices"** (UMUAI 34(2); [record](https://dare.uva.nl/id/48132c6a-a861-4223-80df-70b6c9b5db2b)).
Method: two online studies (n = 502, n = 504). Finding: comparative justifications were effective for health-aware
recommendations. The best strategies compared food features and tied them to the user's own motivations. Relevance: a
reason that **compares** the pick with something the user knows ("like your X, but…") is the evidence-backed form.

## 3. Food psychology: neophobia, exposure, disgust and bridges

**Pliner and Hobden 1992, "Development of a scale to measure the trait of food neophobia in humans"** (Appetite;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:1489209)).
Method: 10-item Food Neophobia Scale (FNS), three behavioural validation studies. Finding: reliable, predicted
laboratory food choices, and correlated with trait anxiety, age, experience seeking and "familiarity and experience with
unusual foods". Not related to gender. Relevance: openness to new food is a **personal trait**, measurable from
behaviour. This is the basis for learning openness per user, never per place.

**Tuorila et al. 2001, "Food neophobia among the Finns and related responses to familiar and unfamiliar foods"** (Food
Quality and Preference; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=TITLE:%22Food%20neophobia%20among%20the%20Finns%22)).
Method: representative sample, n = 1,083, 20 foods rated for familiarity and willingness to try. Finding: people high
in neophobia **were less likely to have tasted the rated foods**. Neophobia predicted willingness for unfamiliar foods
and also for some familiar ones. Relevance: how many dishes someone has already eaten is itself a proxy for openness.
A "tap the dishes you've had" count would measure exactly the thing we lack.

**Raudenbush and Frank 1999, "Assessing food neophobia: the role of stimulus familiarity"** (Appetite;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:10097030)).
Method: neophobic and neophilic participants sampled familiar and novel foods. Finding: the groups responded alike to
familiar foods. On novel foods they **differed most in willingness to try and least in liking after tasting**.
Relevance: for unfamiliar dishes, the main risk is that the user will not *try* them, not that they will hate them.
That makes the **reason text and the photo** the main levers, more than the flavour score.

**Pliner, Pelchat and Grabski 1993, "Reduction of neophobia in humans by exposure to novel foods"** (Appetite;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:8507067)).
Method: part 1 regressions; part 2, tasting 7 novel versus 7 familiar foods, then choosing in 11 new novel/familiar
pairs. Finding: willingness to try novel foods was predicted by expected disliking **and perceived danger**. For
familiar foods only expected disliking mattered. Relevance: unfamiliar dishes carry an extra "is this safe?" cost.
Dietary safety (PRD §6.2) and a plain description reduce it.

**Pliner 2008, "Cognitive schemas: how can we use them to improve children's acceptance of diverse and unfamiliar
foods?"** (British Journal of Nutrition 99 suppl. 1; [PDF](https://resolve.cambridge.org/core/services/aop-cambridge-core/content/view/31263EA6D91ADCB75F4A5D9E2C43BBE2/S0007114508892446a.pdf/cognitive-schemas-how-can-we-use-them-to-improve-childrens-acceptance-of-diverse-and-unfamiliar-foods.pdf)).
Review by the FNS author. Findings reported:
- With a "good taste" sign, 55 % of children took a novel food, against 39 % without one.
- Adding a familiar flavour principle made a novel food look familiar.
- Children pre-exposed to four *very palatable* novel foods later accepted more *other* novel foods than children
  exposed to familiar foods or to *unpalatable* novel foods. A similar result held for adults.

Relevance: this is the strongest support for the bridge idea. **The first new dishes a user meets should be very
likely to please.** A bad first novel dish teaches "new food is bad".

**Stallberg-White and Pliner 1999, "The effect of flavor principles on willingness to taste novel foods"** (Appetite;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:10502365)).
Method: participants chose a familiar, liked sauce, then rated willingness to taste novel and familiar foods with and
without it; in the main study they saw the real foods. Finding: the familiar sauce **raised willingness for the novel
food** but had no effect, or a negative one, on familiar foods. The effect interacted with food adventurousness.
Relevance: a direct test of Rozin's "flavour principle" idea. A novel dish that carries a flavour the user already
loves is easier to try.

**Pliner and Stallberg-White 2000, "'Pass the ketchup, please': familiar flavors increase children's willingness to
taste novel foods"** (Appetite; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:10744896)).
Finding: after repeated exposure to one dip, adding that dip raised willingness to taste an unfamiliar chip but not a
familiar one. Relevance: replication in children with a lab-made "flavour principle".

**Pelchat and Pliner 1995, "'Try it. You'll like it.' Effects of information on willingness to try novel foods"**
(Appetite; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:7611749)).
Method: three experiments, in a laboratory and a cafeteria. Finding: "taste" information improved responses to 4 of 5
novel foods; nutrition information showed only a non-significant trend. The authors suggest that in safe settings,
rejection is driven by **fear of a bad sensory experience**. Relevance: the reason should say what the dish *tastes
like*, in food-writer words (PRD §6.7), not why it is healthy or famous.

**Hobden and Pliner 1995, "Effects of a model on food neophobia in humans"** (Appetite;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:8561482)).
Finding: a neophilic model increased novel choices, mainly for low-neophobia people. Neophobia could be raised or
lowered, but the effect **did not generalise** to foods that were not modelled. Relevance: social proof ("others loved
it") is a weak, item-specific lever. It is not a substitute for taste fit.

**Pliner and Loewen 2002, "The effects of manipulated arousal on children's willingness to taste novel foods"**
(Physiology & Behavior; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:12126992)).
Finding: willingness to taste moderately novel foods rose as arousal fell. Extremely novel foods were unaffected.
Relevance: weak, child-only evidence. It is consistent with the interview finding that the hungry, tired, cautious
decider is the least open. That is a hypothesis about hunger level, not a rule.

**Wardle et al. 2003** (randomised trial, n = 156 parents; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:12781165)),
**Caton et al. 2013** (n = 72 toddlers, 10 exposures; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:23110783)) and
**Williams et al. 2008** ([Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:18585415)).
Findings:
- Daily tasting for 14 days raised liking, ranking and intake of a disliked vegetable more than information or no
  intervention did (Wardle).
- **Five exposures** were enough to increase intake of a novel vegetable, and the effect lasted 5 weeks. Adding a
  familiar taste did not add more (Caton).
- Earlier work needed 10–15 exposures. Fewer exposures were needed as more foods were added (Williams, small clinical sample).

Relevance: repeated *tasting* builds liking, but all three are child studies about eating, not seeing a card. For us,
showing a declined dish again is a hypothesis, not evidence-backed.

**Mrkva and Van Boven 2020, "Salience theory of mere exposure"** (JPSP; [PDF](https://par.nsf.gov/servlets/purl/10198302)).
Finding: exposure raised liking, but also made evaluations **more extreme** and more intense. Relative exposure
mattered more than absolute exposure. Relevance: re-showing a dish can amplify a negative first reaction as well as a
positive one. Do not re-show a dish the user rejected (AC-02-04 already avoids repeats).

**La Barbera et al. 2018, "Understanding Westerners' disgust for the eating of insects: the role of food neophobia and
implicit associations"** (Food Quality and Preference; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2017.10.002)).
Finding: neophobia and disgust each predicted intention to eat insects, and **disgust had considerably more explanatory
power**. Implicit attitudes acted through disgust. Relevance: for level-3 items, the barrier is disgust, which flavour
fit does not address. This supports the level-3 lock.

**Hartmann et al. 2015, "The psychology of eating insects: a cross-cultural comparison"** (Food Quality and Preference;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2015.04.013)).
Method: adults in two countries (n = 502, n = 443), processed versus unprocessed insect foods. Finding: in the sample
where insects are not traditional food, processed products were preferred to unprocessed ones. In the other sample
there was no difference. In both, low neophobia, positive taste expectations, social acceptance and **past experience**
predicted willingness. Relevance: whether a dish is hard depends on the eater's experience. That supports the home
exemption, and learning openness from behaviour.

**Tan et al. 2015, "Insects as food: exploring cultural exposure and individual experience as determinants of
acceptance"** (Food Quality and Preference; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2015.01.013)).
Method: 8 focus groups in two cultures, eaters and non-eaters. Finding: cultural exposure set expectations of which
species are appropriate and **how they should be prepared**. Individual experience decided whether judgements came from
memories of eating or from looks and associations. Relevance: qualitative support for "visibility and preparation" as
rubric criteria, and for not assuming what a user knows.

**Gmuer et al. 2016, "Effects of the degree of processing of insect ingredients in snacks on expected emotional
experiences and willingness to eat"** (Food Quality and Preference; [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2016.07.003)).
Method: n = 428, four snacks from flour to whole crickets. Finding: the **"mix" (a familiar snack with whole fried
crickets alongside) was rated more negatively than flour or bits**, and whole crickets were rated better than
expected. Relevance: **the main counter-evidence to a naive bridge.** Pairing a familiar carrier with a *visible*
unusual element can backfire. A bridge must be familiar in flavour and format and low on the challenge scale, never
"your favourite plus something shocking".

**Fischer and Steenbekkers 2018, "All insects are equal, but some insects are more equal than others"** (British Food
Journal; [PMC5974696](https://pmc.ncbi.nlm.nih.gov/articles/PMC5974696)).
Method: n = 140, mostly students. Finding: "trying specific insects influences the willingness to eat those specific
insects" more than general willingness. The paper cites earlier findings that disgust is lower for invisible, ground
ingredients, and that visible crickets combined with known foods drew very negative responses. Relevance: experience is
item-specific. One Want to try on one bold dish is weak evidence of openness to every bold dish.

**Schösler, de Boer and Boersema 2012, "Can we cut out the meat of the dish?"** (Appetite;
[Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:21983048)).
Method: representative survey; meal photos rated for attractiveness and likelihood of cooking. Finding: acceptance
followed meal formats and **product familiarity**, and a lack of familiarity and skill held back unfamiliar meals.
Relevance: for Cook at home, unfamiliar dishes carry a skill risk as well as a taste risk. Cook-at-home bridges should
favour familiar techniques.

## 4. Exploration, novelty, calibration and popularity bias

**Li et al. 2010, "A contextual-bandit approach to personalized news article recommendation"** (WWW;
[arXiv:1003.0146](https://arxiv.org/abs/1003.0146)).
Finding: LinUCB gave a **12.5 % click lift** over a context-free bandit on 33 million events, "and the advantage becomes
even greater when data gets more scarce". It also introduced replay evaluation, which needs logged random exposure.
Relevance: exploration pays off precisely in sparse data, but it must be logged to be evaluated (round-1 stage 1).

**Chapelle and Li 2011, "An empirical evaluation of Thompson sampling"** (NIPS;
[PDF](https://papers.nips.cc/paper/2011/file/e53a0a2978c28872a4505bdb51db06dc-Paper.pdf)).
Finding: Thompson sampling is "highly competitive" with UCB on display ads and news, and simple enough to be a standard
baseline. Relevance: the stretch-slot method in round 1 is a sound default.

**McInerney et al. 2018, "Explore, exploit, and explain: personalizing explainable recommendations with bandits"**
(RecSys; [slides](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)).
Finding: Spotify's BaRT treats each explanation and item pair as a bandit action ("recommendations as treatments"),
and argues that collaborative filtering alone perpetuates popularity concentration. Relevance: the bridge reason and
the bridge dish should be judged **together**, because the reason is part of the treatment.

**Steck 2018, "Calibrated recommendations"** (RecSys; [PDF](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)).
Finding: accuracy-optimised lists crowd out a user's lesser interests ("70 % romance, 30 % action" should show up as
roughly that mix). A KL-divergence calibration metric and a greedy re-ranker fix this. Relevance: a **formal version of
the portfolio idea**. The first batch can be calibrated to the user's evident mix (home cuisines plus favourites'
cuisines), with a deliberate share left for one bridge.

**Abdollahpouri et al. 2019, "The impact of popularity bias on fairness and calibration in recommendation"**
([arXiv:1910.05755](https://arxiv.org/abs/1910.05755)).
Finding: the groups hurt most by popularity bias are those least interested in popular items. Greater popularity
amplification goes with greater miscalibration. Relevance: a global fame prior would systematically disadvantage users
whose home cuisines are less documented online. Our round-1 data show regional fame medians from 4 to 27.

**Klimashevskaia et al. 2024, "A survey on popularity bias in recommender systems"** (UMUAI;
[arXiv:2308.01118](https://arxiv.org/abs/2308.01118)).
Finding: popularity bias "may" limit value and reinforce itself. The field relies almost entirely on offline
computation, with untested assumptions about real-world harm. Relevance: a reason for caution, not panic. Fame as a
familiarity tie-break is defensible if it is measured, within-cuisine and audited.

**Ge, Delgado-Battenfeld and Jannach 2010, "Beyond accuracy: evaluating recommender systems by coverage and
serendipity"** (RecSys; [PDF](https://web-ainf.aau.at/pub/jannach/files/Conference_RecSys2010.pdf)).
Finding: serendipity means unexpected *and useful*. There is a trade-off between coverage and serendipity, and metrics
should reflect perceived quality. Relevance: a bridge counts as serendipitous only if it is both unexpected and liked.
Its metric must include acceptance, not just novelty.

## 5. Explanations, trust, first impressions and risk

**Herlocker, Konstan and Riedl 2000, "Explaining collaborative filtering recommendations"** (CSCW;
[abstract via OpenAlex](https://api.openalex.org/works/doi:10.1145/358916.358995)).
Finding: explanations "can improve the acceptance" of recommender systems, and some components are more compelling than
others (about 2,250 citations in OpenAlex). Relevance: foundational support for always giving a reason (PRD §6.7).

**Bilgic and Mooney 2005, "Explaining recommendations: satisfaction vs. promotion"** (IUI workshop;
[record](https://www.cs.utexas.edu/~ai-lab/pub-view.php?PubID=51494)).
Finding: some explanation styles persuade without helping users judge accurately. The proposed keyword and influence
styles ("because you liked X") improved users' estimates of item quality. Relevance: the bridge reason should help the
user **predict** whether they will like it, not just push them. "If you like X, this is its cousin" is an
influence-style explanation, and it is only honest if X really drove the pick.

**Kunkel et al. 2019, "Let me explain: impact of personal and impersonal explanations on trust in recommender
systems"** (CHI; [record](https://interactivesystems.info/publications/let-me-explain-impact-of-personal-and-impersonal-explanations-on-trust-in-recommender-systems-2019)).
Finding: human-written explanations were rated higher than item-similarity ones, and explanation quality
"significantly influenced perceived recommendation quality as well as trust". Relevance: food-writer reasons (PRD
§6.7) are a trust lever. Template-like "similar to X" text is the weak version.

**Dietvorst, Simmons and Massey 2015, "Algorithm aversion: people erroneously avoid algorithms after seeing them err"**
(J. Exp. Psychol. General; [PDF](https://faculty.wharton.upenn.edu/wp-content/uploads/2016/11/20-Dietvorst-Simmons-Massey-2015.pdf)).
Method: 5 studies. Finding: after seeing an algorithm err, people lost confidence in it faster than in a human making
the same mistake, even when the algorithm outperformed the human. Relevance: **a single off-putting first pick costs
more trust than its base rate suggests.** This is the strongest general argument for a conservative first batch. Note
it is not a food study.

**Tversky and Kahneman 1991, "Loss aversion in riskless choice: a reference-dependent model"** (QJE;
[abstract](https://www.casact.org/abstract/loss-aversion-riskless-choice-reference-dependent-model)).
Finding: losses and disadvantages weigh more than equivalent gains. Relevance, as an inference: a disliked unfamiliar
pick (a loss against the user's usual meal) weighs more than a pleasant discovery. This supports caution only while
the app knows little.

**Read and Loewenstein 1995, "Diversification bias"** (J. Exp. Psychol. Applied;
[PDF](https://www.cmu.edu/dietrich/sds/docs/loewenstein/DiversificationBias.pdf)).
Finding: people choose more variety when they pick a set for later than when they choose one item at a time, through
choice bracketing and time contraction. Relevance: Today shows six picks at once, and users judge the *set*. A varied
portfolio matches how people evaluate bundles, and a monotone "greatest hits" set may feel worse than its items.

**Knijnenburg, Willemsen and Kobsa 2011, "A pragmatic procedure to support the user-centric evaluation of recommender
systems"** (RecSys; [PDF](https://pure.tue.nl/ws/files/3726364/37797057097875.pdf)).
Finding: "recommendation set variety can influence perceived recommendation quality", confirmed repeatedly. The paper
gives validated questionnaire items: "The recommendations contained a lot of variety", "I liked the items recommended
by the system", "The recommended items fitted my preference". Relevance: ready-made, validated items for the
owner-pilot survey on the first batch (§7, check F7).

## 6. Evidence table

| # | Claim | Strength | Papers |
|---|---|---|---|
| 1 | Two to four good signals let personal recommendations beat a non-personal baseline; before that, the baseline wins | Moderate (movies, ratings; not food, not favourites) | Kluver and Konstan 2014; Christakopoulou et al. 2016; Rashid et al. 2002 |
| 2 | Popular items are the ones new users can respond to | Moderate | Rashid et al. 2002; Lee et al. 2019; Graus and Willemsen 2015 |
| 3 | Popular items carry less information about personal taste than distinguishing items | Moderate | Lee et al. 2019 (n = 84); Rashid et al. 2002; Sepliarskaia et al. 2018 |
| 4 | Popularity bias miscalibrates users with niche tastes, unequally across groups | Moderate (offline) | Abdollahpouri et al. 2019; Steck 2018; Klimashevskaia et al. 2024 |
| 5 | Food neophobia is a personal trait that predicts willingness to try unfamiliar food and goes with having tasted fewer foods | Strong | Pliner and Hobden 1992; Tuorila et al. 2001; Raudenbush and Frank 1999; Hartmann et al. 2015 |
| 6 | Unfamiliarity mainly lowers willingness to try, less so liking after tasting | Moderate | Raudenbush and Frank 1999; Pelchat and Pliner 1995; Pliner et al. 1993 |
| 7 | A familiar flavour principle on a novel food raises willingness to taste it (the "bridge") | Moderate (lab, sauces, small samples) | Stallberg-White and Pliner 1999; Pliner and Stallberg-White 2000; Pliner 2008 |
| 8 | Good-tasting first novel foods raise later acceptance of other novel foods; bad ones do not | Moderate to weak (mainly children) | Pliner 2008 (reviewing Pliner and Loewen); Pliner et al. 1993 |
| 9 | Saying what a novel food tastes like raises trying | Moderate | Pelchat and Pliner 1995; Pliner 2008 (55 % vs 39 %) |
| 10 | A familiar carrier with a visible unusual animal element can lower acceptance | Moderate (insects) | Gmuer et al. 2016; Fischer and Steenbekkers 2018; Hartmann et al. 2015 |
| 11 | For the most challenging items, disgust outweighs neophobia | Moderate (insects) | La Barbera et al. 2018; Hartmann et al. 2015 |
| 12 | What counts as challenging depends on the eater's culture and own experience, and is item-specific | Moderate | Tan et al. 2015; Hartmann et al. 2015; Fischer and Steenbekkers 2018 |
| 13 | Repeated tasting raises liking (about 5–15 exposures) | Strong for children tasting; weak for adults seeing cards | Wardle et al. 2003; Caton et al. 2013; Williams et al. 2008 |
| 14 | Exposure can make evaluations more extreme, not only more positive | Moderate (non-food) | Mrkva and Van Boven 2020 |
| 15 | Food choices are visually driven | Moderate | Elsweiler et al. 2017; Tan et al. 2015 |
| 16 | Early visible errors cost an algorithm more trust than a human; new users abandon on early disappointment | Moderate (not food) | Dietvorst et al. 2015; Golbandi et al. 2011 |
| 17 | Losses weigh more than equal gains | Strong (general); transfer to recommendations is inference | Tversky and Kahneman 1991 |
| 18 | Explanation quality raises trust; influence-style reasons help users judge, and comparative justifications work in food | Moderate | Kunkel et al. 2019; Bilgic and Mooney 2005; Herlocker et al. 2000; Starke et al. 2024 |
| 19 | People want variety when judging a set; variety raises perceived quality; calibrated mixes protect minority interests | Moderate | Read and Loewenstein 1995; Knijnenburg et al. 2011; Steck 2018 |
| 20 | Cuisines cluster by ingredient overlap, and similarity is computable without naming places | Moderate | Sajadmanesh et al. 2017; Teng et al. 2012 |
| 21 | Ingredient-sharing "food pairing" is not a universal rule | Moderate | Ahn et al. 2011; Jain et al. 2015 |
| 22 | Component-level (ingredient) reasoning beats whole-dish collaborative filtering when data are sparse | Weak to moderate | Freyne and Berkovsky 2010; Teng et al. 2012 |
| 23 | Bandit exploration helps most with sparse data and needs logged exposure to be evaluated | Strong | Li et al. 2010; Chapelle and Li 2011; Christakopoulou et al. 2016 |
| 24 | Food recommender research has not addressed new-user cold start or online evaluation | Moderate (as of the surveys) | Trattner and Elsweiler 2017; Min, Jiang and Jain 2019 |
| 25 | Stress or arousal lowers willingness to try novel food | Weak (children) | Pliner and Loewen 2002 |

## 7. What the evidence says about the first batch

### 7.1 How much do three favourites and a home region tell us?

- **About taste: enough to start, not enough to be confident** (rows 1, 3, 22). Three self-chosen favourites are
  probably more informative than famous items we choose (row 3). Our engine reasons on flavour components, which helps
  with sparse data (row 22). But Kluver and Konstan show a safe baseline can still win at n ≤ 3. So the first batch
  should **include** a plain top-score pick and also **hedge**.
- **About familiarity: almost nothing** (rows 5, 6, 12). Favourites are positive and probably comfort foods. They do
  not reveal travel, exposure or neophobia. Neophobia tracks the number of foods already tasted (Tuorila et al. 2001),
  which we do not observe. Home region does not tell us neophobia: the FNS is a personal trait (row 5), and PRD §6.8
  forbids using place as a proxy anyway.
- **Implication:** in session 1, treat each user as having **unknown openness** and use a portfolio. This is the
  classic answer when an estimate is uncertain and losses weigh more than gains (rows 16, 17). It is not a claim that
  the user is cautious.

### 7.2 The coordinator's proposal, item by item

| Element | Supported by | Contradicted or limited by | Verdict |
|---|---|---|---|
| 1–2 Taste of home picks | Rows 5, 12 (experience defines what is easy); PRD §6.6 | None found | Keep (already AC-02-11) |
| 2 "familiar neighbours" from cuisines the user evidently knows | Rows 2, 19, 20; Steck calibration; Sajadmanesh similarity | Row 4: if "widely known" means global fame, it is biased | Keep. Define "evidently knows" as home cuisines plus favourites' cuisines. "Widely known" = **within-cuisine** fame percentile only, used only in session 1 and only as a tie-break |
| 1 "bridge" (new cuisine, very close to a favourite, reason names the favourite) | Rows 7, 8, 9, 18 | Row 10 (a familiar carrier plus a visible unusual element backfires); row 12 (experience is item-specific) | Keep, with conditions: challenge level 0 (at most 1), the highest fit among new-cuisine dishes, and a reason that names the shared flavour |
| 1 plain top score | Row 1 (personal signal starts to pay off at about 3); keeps the engine honest for evaluation | Row 16 if the top score is unfamiliar and bold | Keep, but it inherits the level cap |
| No challenge level ≥ 2 in the first batch | Rows 11, 16, 17, 8 (a bad first novel food teaches "new is bad") | Rows 12, 5: some users are open from day one; the cap slightly delays them | Keep. Home picks stay exempt; unlock as in round 1 |
| Optional "tap the dishes you've had" (8 well-known dishes), off by default | Row 2 (fast to answer); Tuorila (the count measures experience breadth); Graus and Willemsen (choice is low effort) | Row 3 (famous items say little about taste); adds an onboarding step (AC-01 has 4 steps) | Agree with "off by default, add only if the first batch misses". If added, choose dishes for spread, not fame alone (Rashid's popularity × entropy), and store answers as **familiarity**, never as liking |

### 7.3 Gaps: what nobody has tested

- No study tests a **portfolio first slate for food**. The support is indirect: calibration, diversification bias, and
  set variety.
- Flavour-principle studies used **sauces on single foods** in a lab, not whole dishes shown as photos. Transfer to a
  "cousin dish" is an inference.
- Almost all disgust evidence is about **insects**. Extending it to level-2 items (offal, visible heads) is an inference.
- Exposure studies are about **tasting**, mostly in children.

## 8. Implications for Flavor Hunter

Each item is concrete and testable, and its pass criterion is written now, before any data. "Replay" means the
deterministic replay over the 34 synthetic personas used for E1–E3 in round 1. "Rating study" means the frozen design
in `docs/research/model-evaluation-plan.md`; everything here is **exploratory** and reported beside it, never instead of it.
Proportions get Wilson 95 % CIs; differences get the plan's paired user-level bootstrap (10,000 resamples).

1. **F1. First-batch portfolio rule (session 1 only).**
   - Slots: Taste of home (1–2, AC-02-11) · familiar neighbours (2) · bridge (1) · top score (1).
   - Session 1 ends after the first refresh or the first Eat this, whichever comes first.
   - Challenge cap 0–1 for every non-home slot.
   - Evaluate: replay. Pass when the composition is correct in 100 % of first batches where enough eligible dishes
     exist, there are 0 level ≥ 2 non-home picks, and 0 dietary violations (the existing safety suite).
   - Fallback when a slot has no candidate: it becomes a top-score pick under the same cap. The replay reports how
     often this happens per persona.
2. **F2. Define "cuisines the user evidently knows" without place rules.**
   - Known set: home cuisines plus the favourites' cuisines.
   - Nearby set: the top-k by catalog ingredient-distribution similarity (1 − JS divergence, Sajadmanesh et al.).
     It is computed the same way for every cuisine in dbt, with `k` in `engine_config`.
   - Evaluate in the rating study: does P(eaten | dish in known set) exceed P(eaten | dish elsewhere)?
   - Pass, so the definition is kept: the ratio's 95 % CI lower bound is above 1.5. Otherwise the familiar-neighbour
     slots fall back to "same cuisine as a favourite" only.
3. **F3. Fame as a familiarity proxy, session 1 only, within-cuisine.**
   - Use the within-cuisine sitelink percentile as a tie-break among familiar-neighbour candidates.
   - Evaluate in the rating study: Spearman correlation between the percentile and the "eaten" answer, with a
     user-cluster bootstrap CI.
   - Keep it only if the CI lower bound is above 0.15 **and** the round-1 E3 culture-coverage check still passes.
     Otherwise drop fame entirely.
4. **F4. Bridge selection and reason.**
   - Bridge = the eligible level-0 (at most level-1) main from outside the known set with the highest fit, which must
     also be at least `b` similar to one favourite (`b` in `engine_config`).
   - The reason names that favourite and the shared flavour ("If you love X, this is its cousin: the same Y"; PRD §6.7).
     It never calls the dish unusual (DESIGN §9).
   - Evaluate in the rating study, on uneaten dishes: compare the would-try share (Yes + Maybe) of dishes the rule would
     choose as bridges with other new-cuisine dishes of similar fit.
   - Pass (non-inferior): the difference has a CI lower bound above −0.10. **Win:** a point estimate of +0.10 or more
     with a CI lower bound above 0.
5. **F5. Calibration of the first batch.** Report Steck's KL between the first batch's cuisine mix and the target mix
   (known cuisines, plus one bridge share), against option A, in the replay. Pass when F1's batch has a lower KL than A
   for at least 90 % of personas. This is descriptive and guards against an all-home or all-famous batch.
6. **F6. Keep the challenge cap; learn openness per item family, not globally.** Fischer and Steenbekkers show
   experience is item-specific. So one Want to try on a level-2 dish unlocks level 2, not level 3 (refining round-1
   guardrail 3). Evaluate in the replay: 0 level-3 picks for personas with only a level-2 unlock event (it must be
   exactly 0). Owner decision, default yes.
7. **F7. Owner-pilot first-impression survey** (descriptive, no verdict). After the first batch, ask three validated
   items from Knijnenburg et al. (variety, liked the items, fitted my preference) on 1–5, plus "Was any pick
   off-putting?" (yes/no). This gives the baseline for the trigger in item 8.
8. **F8. Trigger for "tap the dishes you've had".**
   - A "first-batch miss" is a session 1 in which the user does any of: Nope or Not for me on 3 or more of the 6 picks,
     refresh twice without Eat this or Want to try, or answers yes to "off-putting".
   - With at least 30 new users, add the step if the miss share's Wilson 95 % CI lower bound is above 0.25.
   - If added: 8 dishes chosen for spread across flavour clusters, among the top within-cuisine fame per cluster, never
     two from one cuisine. The count of "had it" seeds openness (Tuorila et al.). Answers are never used as liking.
9. **F9. Exploration stays at stage 1.** Do not add a bandit stretch slot to session 1 (rows 16, 23). The bridge is the
   only exploration in the first batch. It is deterministic and explained, and it is logged with its slot type, so
   it can later become a bandit arm (Li et al. replay needs logged propensities).

## References

All links opened on 2026-12-20. Europe PMC (REST API) and OpenAlex links return the indexed publisher abstract record as JSON; the Europe PMC web pages refuse automated requests.

- Abdollahpouri, H., Mansoury, M., Burke, R., Mobasher, B. (2019). The impact of popularity bias on fairness and calibration in recommendation. [arXiv:1910.05755](https://arxiv.org/abs/1910.05755)
- Ahn, Y.-Y., Ahnert, S. E., Bagrow, J. P., Barabási, A.-L. (2011). Flavor network and the principles of food pairing. Scientific Reports 1:196. [arXiv:1111.6074](https://arxiv.org/abs/1111.6074)
- Bilgic, M., Mooney, R. J. (2005). Explaining recommendations: satisfaction vs. promotion. Beyond Personalization workshop, IUI. [record](https://www.cs.utexas.edu/~ai-lab/pub-view.php?PubID=51494)
- Caton, S. J., et al. (2013). Repetition counts: repeated exposure increases intake of a novel vegetable in pre-school children. Br J Nutr. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:23110783)
- Chapelle, O., Li, L. (2011). An empirical evaluation of Thompson sampling. NIPS. [PDF](https://papers.nips.cc/paper/2011/file/e53a0a2978c28872a4505bdb51db06dc-Paper.pdf)
- Christakopoulou, K., Radlinski, F., Hofmann, K. (2016). Towards conversational recommender systems. KDD. [MSR page](https://www.microsoft.com/en-us/research/publication/towards-conversational-recommender-systems/)
- Dietvorst, B. J., Simmons, J. P., Massey, C. (2015). Algorithm aversion: people erroneously avoid algorithms after seeing them err. J Exp Psychol Gen 144(1). [PDF](https://faculty.wharton.upenn.edu/wp-content/uploads/2016/11/20-Dietvorst-Simmons-Massey-2015.pdf)
- Elahi, M., Ricci, F., Rubens, N. (2016). A survey of active learning in collaborative filtering recommender systems. Computer Science Review 20. [record](https://bia.unibz.it/esploro/outputs/journalArticle/A-survey-of-active-learning-in/991006479696201241)
- Elsweiler, D., Trattner, C., Harvey, M. (2017). Exploiting food choice biases for healthier recipe recommendation. SIGIR. [PDF](https://eprints.whiterose.ac.uk/id/eprint/165585/1/SIGIR2017%20-%20Morgan%20A%20Harvey.pdf)
- Fischer, A. R. H., Steenbekkers, L. P. A. (2018). All insects are equal, but some insects are more equal than others. British Food Journal 120(4). [PMC5974696](https://pmc.ncbi.nlm.nih.gov/articles/PMC5974696)
- Freyne, J., Berkovsky, S. (2010). Intelligent food planning: personalized recipe recommendation. IUI. [PDF](https://shlomo-berkovsky.github.io/files/pdf/IUI10b.pdf)
- Ge, M., Delgado-Battenfeld, C., Jannach, D. (2010). Beyond accuracy: evaluating recommender systems by coverage and serendipity. RecSys. [PDF](https://web-ainf.aau.at/pub/jannach/files/Conference_RecSys2010.pdf)
- Gmuer, A., Nuessli Guth, J., Hartmann, C., Siegrist, M. (2016). Effects of the degree of processing of insect ingredients in snacks on expected emotional experiences and willingness to eat. Food Quality and Preference. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2016.07.003)
- Golbandi, N., Koren, Y., Lempel, R. (2011). Adaptive bootstrapping of recommender systems using decision trees. WSDM. [OpenAlex](https://api.openalex.org/works/doi:10.1145/1935826.1935910)
- Graus, M. P., Willemsen, M. C. (2015). Improving the user experience during cold start through choice-based preference elicitation. RecSys. [OpenAlex](https://api.openalex.org/works/doi:10.1145/2792838.2799681)
- Hartmann, C., Shi, J., Giusto, A., Siegrist, M. (2015). The psychology of eating insects: a cross-cultural comparison between Germany and China. Food Quality and Preference. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2015.04.013)
- Herlocker, J. L., Konstan, J. A., Riedl, J. (2000). Explaining collaborative filtering recommendations. CSCW. [OpenAlex](https://api.openalex.org/works/doi:10.1145/358916.358995)
- Hobden, K., Pliner, P. (1995). Effects of a model on food neophobia in humans. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:8561482)
- Jain, A., Rakhi, N. K., Bagler, G. (2015). Analysis of food pairing in regional cuisines of India. PLOS ONE 10(10). [arXiv:1505.00890](https://arxiv.org/abs/1505.00890)
- Klimashevskaia, A., Jannach, D., Elahi, M., Trattner, C. (2024). A survey on popularity bias in recommender systems. UMUAI. [arXiv:2308.01118](https://arxiv.org/abs/2308.01118)
- Kluver, D., Konstan, J. A. (2014). Evaluating recommender behavior for new users. RecSys. [OpenAlex](https://api.openalex.org/works/doi:10.1145/2645710.2645742); [authors' summary](https://grouplens.org/blog/recommending-for-new-users-is-surprisingly-difficult/)
- Knijnenburg, B. P., Willemsen, M. C., Kobsa, A. (2011). A pragmatic procedure to support the user-centric evaluation of recommender systems. RecSys. [PDF](https://pure.tue.nl/ws/files/3726364/37797057097875.pdf)
- Kunkel, J., Donkers, T., Michael, L., Barbu, C.-M., Ziegler, J. (2019). Let me explain: impact of personal and impersonal explanations on trust in recommender systems. CHI. [record](https://interactivesystems.info/publications/let-me-explain-impact-of-personal-and-impersonal-explanations-on-trust-in-recommender-systems-2019)
- La Barbera, F., Verneau, F., Amato, M., Grunert, K. (2018). Understanding Westerners' disgust for the eating of insects: the role of food neophobia and implicit associations. Food Quality and Preference. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2017.10.002)
- Lee, H., Im, J., Jang, S., Cho, H., Chung, S. (2019). MeLU: meta-learned user preference estimator for cold-start recommendation. KDD. [arXiv:1908.00413](https://arxiv.org/abs/1908.00413)
- Li, L., Chu, W., Langford, J., Schapire, R. E. (2010). A contextual-bandit approach to personalized news article recommendation. WWW. [arXiv:1003.0146](https://arxiv.org/abs/1003.0146)
- McInerney, J., et al. (2018). Explore, exploit, and explain: personalizing explainable recommendations with bandits. RecSys. [slides](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)
- Min, W., Jiang, S., Liu, L., Rui, Y., Jain, R. (2019). A survey on food computing. ACM Computing Surveys. [arXiv:1808.07202](https://arxiv.org/abs/1808.07202)
- Min, W., Jiang, S., Jain, R. (2019 preprint). Food recommendation: framework, existing solutions and challenges. Accepted to IEEE Transactions on Multimedia. [arXiv:1905.06269](https://arxiv.org/abs/1905.06269)
- Mrkva, K., Van Boven, L. (2020). Salience theory of mere exposure: relative exposure increases liking, extremity, and emotional intensity. JPSP. [PDF](https://par.nsf.gov/servlets/purl/10198302)
- Pelchat, M. L., Pliner, P. (1995). "Try it. You'll like it." Effects of information on willingness to try novel foods. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:7611749)
- Pliner, P. (2008). Cognitive schemas: how can we use them to improve children's acceptance of diverse and unfamiliar foods? Br J Nutr 99 (suppl. 1). [PDF](https://resolve.cambridge.org/core/services/aop-cambridge-core/content/view/31263EA6D91ADCB75F4A5D9E2C43BBE2/S0007114508892446a.pdf/cognitive-schemas-how-can-we-use-them-to-improve-childrens-acceptance-of-diverse-and-unfamiliar-foods.pdf)
- Pliner, P., Hobden, K. (1992). Development of a scale to measure the trait of food neophobia in humans. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:1489209)
- Pliner, P., Loewen, R. (2002). The effects of manipulated arousal on children's willingness to taste novel foods. Physiology & Behavior. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:12126992)
- Pliner, P., Pelchat, M., Grabski, M. (1993). Reduction of neophobia in humans by exposure to novel foods. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:8507067)
- Pliner, P., Stallberg-White, C. (2000). "Pass the ketchup, please": familiar flavors increase children's willingness to taste novel foods. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:10744896)
- Rashid, A. M., et al. (2002). Getting to know you: learning new user preferences in recommender systems. IUI. [PDF](https://files.grouplens.org/papers/voi-final.pdf)
- Raudenbush, B., Frank, R. A. (1999). Assessing food neophobia: the role of stimulus familiarity. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:10097030)
- Read, D., Loewenstein, G. (1995). Diversification bias: explaining the discrepancy in variety seeking between combined and separated choices. J Exp Psychol Applied 1(1). [PDF](https://www.cmu.edu/dietrich/sds/docs/loewenstein/DiversificationBias.pdf)
- Sajadmanesh, S., et al. (2017). Kissing cuisines: exploring worldwide culinary habits on the web. WWW Companion. [arXiv:1610.08469](https://arxiv.org/abs/1610.08469)
- Schösler, H., de Boer, J., Boersema, J. J. (2012). Can we cut out the meat of the dish? Constructing consumer-oriented pathways towards meat substitution. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:21983048)
- Sepliarskaia, A., Kiseleva, J., Radlinski, F., de Rijke, M. (2018). Preference elicitation as an optimization problem. RecSys. [PDF](https://pure.uva.nl/ws/files/64494156/3240323.3240352.pdf)
- Stallberg-White, C., Pliner, P. (1999). The effect of flavor principles on willingness to taste novel foods. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:10502365)
- Starke, A. D., Musto, C., Rapp, A., Semeraro, G., Trattner, C. (2024). "Tell me why": using natural language justifications in a recipe recommender system to support healthier food choices. UMUAI 34(2). [record](https://dare.uva.nl/id/48132c6a-a861-4223-80df-70b6c9b5db2b)
- Steck, H. (2018). Calibrated recommendations. RecSys. [PDF](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)
- Tan, H. S. G., Fischer, A. R. H., Tinchan, P., Stieger, M., Steenbekkers, L. P. A., van Trijp, H. C. M. (2015). Insects as food: exploring cultural exposure and individual experience as determinants of acceptance. Food Quality and Preference. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=DOI:10.1016%2Fj.foodqual.2015.01.013)
- Teng, C.-Y., Lin, Y.-R., Adamic, L. A. (2012). Recipe recommendation using ingredient networks. WebSci. [arXiv:1111.3919](https://arxiv.org/abs/1111.3919)
- Trattner, C., Elsweiler, D. (2017). Food recommender systems: important contributions, challenges and future research directions. [arXiv:1711.02760](https://arxiv.org/abs/1711.02760)
- Tuorila, H., Lähteenmäki, L., Pohjalainen, L., Lotti, L. (2001). Food neophobia among the Finns and related responses to familiar and unfamiliar foods. Food Quality and Preference. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=TITLE:%22Food%20neophobia%20among%20the%20Finns%22)
- Tversky, A., Kahneman, D. (1991). Loss aversion in riskless choice: a reference-dependent model. QJE 106(4). [abstract](https://www.casact.org/abstract/loss-aversion-riskless-choice-reference-dependent-model)
- Vartak, M., et al. (2017). A meta-learning perspective on cold-start recommendations for items. NeurIPS. [PDF](https://proceedings.neurips.cc/paper/2017/file/51e6d6e679953c6311757004d8cbbba9-Paper.pdf)
- Wardle, J., et al. (2003). Increasing children's acceptance of vegetables; a randomized trial of parent-led exposure. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:12781165)
- Williams, K. E., Paul, C., Pizzo, B., Riegel, K. (2008). Practice does make perfect: a longitudinal look at repeated taste exposure. Appetite. [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&query=EXT_ID:18585415)
- Zhang, W., et al. (2025). Cold-start recommendation towards the era of large language models (LLMs): a comprehensive survey and roadmap. [arXiv:2501.01945](https://arxiv.org/abs/2501.01945)
