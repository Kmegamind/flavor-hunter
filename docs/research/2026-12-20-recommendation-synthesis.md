# Recommendation research synthesis: the first batch, the rules after it, and what the owner decides

Date: 2026-12-20 · Status: **synthesis and proposal; nothing here is decided until the owner signs it in
`docs/decisions.md`** · Combines round 1 and the four round-2 studies listed below · Serves: PRD §6.2, §6.3, §6.6,
§6.7, §6.8, AC-01-21, AC-02-04 to AC-02-20, AC-03-03, AC-08-13, AC-11-19 to AC-11-33 · No code, live database or LLM
call was used. Every number below is quoted from a source document; none is new.

**Sources and short names used in this document**

| Short name | Document | What it is |
|---|---|---|
| **R1** | [`2026-12-20-recommendation-rules.md`](2026-12-20-recommendation-rules.md) | Round 1: five ranking options, the 0–3 challenge level, fame bias, checks E1–E5, 8 open decisions (§6.5) |
| **U** | [`2026-12-20-rec-users.md`](2026-12-20-rec-users.md) | Round 2, users: re-mined interviews (P1–P7), 13 public user-voice pages, recommendations R1–R8, study appendix C |
| **T** | [`2026-12-20-rec-technical.md`](2026-12-20-rec-technical.md) | Round 2, technical: engine walk-through, a catalog simulation (§0.2), portfolio and bridge algorithms, logging, replay checks F1–F9 |
| **L** | [`2026-12-20-rec-literature.md`](2026-12-20-rec-literature.md) | Round 2, literature: 46 sources, a 25-row evidence table (§6), checks F1–F9 |
| **C** | [`2026-12-20-rec-competitors.md`](2026-12-20-rec-competitors.md) | Round 2, competitors: 29 products, patterns (§4), checks P1–P6 and 5 open decisions (§6.7) |

Two of the studies number their checks F1–F9. In this document they are written **TF1–TF9** (technical) and
**LF1–LF9** (literature). Users' recommendations are **UR1–UR8**. Round 1's checks stay **E1–E5**; competitors' stay
**P1–P6**.

**One rule for everything below.** No rule, check, slot or example names a particular place. "Known cuisines",
"within-region fame" and the challenge level are computed by the same formula for every cuisine region (PRD §6.8;
R1 §6.2, T §2, C §5).

---

## 1. One-page answer

**The problem in one line.** Three favourites and a home region fix a taste sweet spot, but they cannot tell apart the
~50 dishes that fit it equally well: the fit gap between the 1st and 6th main is a median 0.012, below the 0.02 seeded
jitter, so the seed, not the taste, picks today's first six ([T §0.2](2026-12-20-rec-technical.md)). The same
simulation finds a median 0 of the top six from the user's home cuisine (mean 14 %) before the Taste of home slot, and
about 1 first batch in 5 with a `gated` main ([T §0.2](2026-12-20-rec-technical.md)). What the inputs do not reveal at
all is familiarity and openness ([L §7.1](2026-12-20-rec-literature.md), [U §A.4](2026-12-20-rec-users.md),
[C §5](2026-12-20-rec-competitors.md)).

**Session 1 (the first batch): a portfolio of six, chosen inside the "equally good" band.**

| Slot | Count | Admission (place-free) | Reason anchor |
|---|---|---|---|
| Taste of home | 1, plus any home dish that wins a familiar slot (so 1–2) | Existing AC-02-11 reservation, unchanged | Home |
| Familiar neighbour | 2 | Cuisine region in the user's **known set** (home cuisines ∪ the favourites' cuisines); within-region fame (top third) only as a fallback when the known set has no candidate | The nearest favourite |
| Bridge | 1 | A cuisine outside the known set, very close in taste to one named favourite, challenge level 0, **and** a verifiable shared fact (ingredient, flavour lean or texture) | "If you like {favourite}…", stating only the verified fact |
| Top score | 2 | Plain taste fit | Flavour words, as now |
| Every slot | — | Runs only on the pool after `eligible()`; challenge level ≤ 1 outside the home slot; an empty slot falls back to top score | — |

Why: all four round-2 studies independently endorse this shape ([U UR1](2026-12-20-rec-users.md),
[T §4](2026-12-20-rec-technical.md), [L §7.2](2026-12-20-rec-literature.md), [C §6.1](2026-12-20-rec-competitors.md)).
It costs almost nothing in fit: filling 2 slots from known cuisines costs a median 0.009, below the jitter
([T §0.2](2026-12-20-rec-technical.md)). The bridge has direct lab support (a familiar flavour raises willingness to
try a novel food; [L §3, evidence rows 7–9](2026-12-20-rec-literature.md)), and every positive surprise in our
interviews came through a trusted pointer ([U §A.2](2026-12-20-rec-users.md)). A conservative first batch is justified
because people lose trust in an algorithm faster than in a person after the same mistake
([L §5, row 16](2026-12-20-rec-literature.md)).

**From session 2 on: round 1's option C, with the portfolio switched off.** Behaviour quickly supersedes onboarding
answers in every benchmark product ([C §4.1, §6.5](2026-12-20-rec-competitors.md)). So the slot constraints drop, the
home guarantee stays, and the challenge penalty `w(u)` that fades with learned openness takes over
([R1 §5 C, §6.3](2026-12-20-recommendation-rules.md)): at most one level ≥ 2 dish per set and never in slot 1; level 3
locked until the user unlocks it, then at most 1 per 3 local days. Openness is learned per item family, not globally
([L LF6](2026-12-20-rec-literature.md)).

**Later stages, unchanged from round 1 except how the stretch slot is randomised.** At about 30 active users: one
stretch slot, after unlock only, with **exact logged propensities** (uniform over the top M, or an ε-mix), not plain
Thompson sampling ([T §6.3](2026-12-20-rec-technical.md)). At about 3,000 Today sessions: a per-dish acceptance prior
normalised within each cuisine region ([R1 §6.1](2026-12-20-recommendation-rules.md)). Fame never enters the score
(R1 decision 5; [T §2.1](2026-12-20-rec-technical.md)).

**What must happen first.** Log the seed, the profile snapshot id and the slot kind with every Today set. The seed is
random and unlogged today, so no batch shown so far could ever be evaluated off-policy, and logs cannot be backfilled
([T §6.1, §8](2026-12-20-rec-technical.md)).

**How we will know.** The portfolio is justified by exact rule checks on a deterministic replay (safety 0, home 100 %,
level ≥ 2 outside home 0, fit loss ≤ 0.02) and by a familiarity check in the rating study, with NDCG used only as a
no-harm check (CI lower bound > −0.05). With about 20 raters, only NDCG differences of about 0.06 to 0.13 are
detectable ([T §7.2](2026-12-20-rec-technical.md)). The full merged list is in §4.

---

## 2. Where the four round-2 studies agree and disagree

### 2.1 Agreement

| # | Point | U | T | L | C |
|---|---|---|---|---|---|
| A1 | The first batch should be a portfolio (home, familiar, one bridge, top score), not a pure ranking | [UR1](2026-12-20-rec-users.md) | [§4](2026-12-20-rec-technical.md) | [§7.2, LF1](2026-12-20-rec-literature.md) | [§6.1](2026-12-20-rec-competitors.md) |
| A2 | Eligibility stays first and untouched; the portfolio only re-ranks the eligible pool | [C.4 hard stop](2026-12-20-rec-users.md) | [§4.2 property 1, §5](2026-12-20-rec-technical.md) | [LF1](2026-12-20-rec-literature.md) | [§6.1, P1, §6.6](2026-12-20-rec-competitors.md) |
| A3 | No challenge level ≥ 2 outside the home slot in session 1 | [§A.3](2026-12-20-rec-users.md) | [§5 caps](2026-12-20-rec-technical.md) | [§7.2, LF1](2026-12-20-rec-literature.md) | [§6.1, P3](2026-12-20-rec-competitors.md) |
| A4 | "Known cuisines" = home cuisines ∪ the favourites' cuisines; never inferred from place | [§A.4, UR4](2026-12-20-rec-users.md) | [§2.1](2026-12-20-rec-technical.md) | [LF2](2026-12-20-rec-literature.md) | [§5](2026-12-20-rec-competitors.md) |
| A5 | Fame never enters the score; if used at all, only as a **within-region** percentile and only in session 1 | [UR4](2026-12-20-rec-users.md) | [§2.1](2026-12-20-rec-technical.md) | [LF3](2026-12-20-rec-literature.md) | [§5](2026-12-20-rec-competitors.md) |
| A6 | The bridge reason names one of the user's own favourites; no anchor, no bridge | [UR3](2026-12-20-rec-users.md) | [§3.2](2026-12-20-rec-technical.md) | [LF4, row 18](2026-12-20-rec-literature.md) | [§4.1 item 5, §6.1](2026-12-20-rec-competitors.md) |
| A7 | "Tap the dishes you've had" stays **off** by default; add it only if a pre-written trigger fires; if added, answers are familiarity, never liking | [UR5](2026-12-20-rec-users.md) | [§2.3, implication 7](2026-12-20-rec-technical.md) | [§7.2, LF8](2026-12-20-rec-literature.md) | [§6.3](2026-12-20-rec-competitors.md) |
| A8 | No exploration (bandit) in session 1; the bridge is the only exploration, deterministic and logged | — | [§6](2026-12-20-rec-technical.md) | [LF9](2026-12-20-rec-literature.md) | — |
| A9 | Openness belongs to the person and is learned from behaviour, never asked and never assumed from place | [UR8](2026-12-20-rec-users.md) | [§5](2026-12-20-rec-technical.md) | [row 5](2026-12-20-rec-literature.md) | [§4, finding 4](2026-12-20-rec-competitors.md) |
| A10 | Do not add a control (an "adventurous" setting or a "less interested in cuisine X" picker) | [UR8](2026-12-20-rec-users.md) | — | — | [§6.6](2026-12-20-rec-competitors.md) |
| A11 | Accuracy gains cannot be shown with about 20 raters; rule checks carry the decision, NDCG is a no-harm check | [C.4 statistics](2026-12-20-rec-users.md) | [§7.2](2026-12-20-rec-technical.md) | [§8 preamble](2026-12-20-rec-literature.md) | [P6](2026-12-20-rec-competitors.md) |

### 2.2 Disagreement, and the default this synthesis takes

| # | Question | Positions | Default taken here, and why |
|---|---|---|---|
| D-a | How many top-score picks, and is home 1 or 1–2? | T: `[home, familiar, familiar, bridge, top, top]`, a home dish may also win a familiar slot ([§4.2](2026-12-20-rec-technical.md)). U, L, C: 1–2 home, 2 familiar, 1 bridge, 1 top ([UR1](2026-12-20-rec-users.md), [LF1](2026-12-20-rec-literature.md), [§6.1](2026-12-20-rec-competitors.md)) | T's list. It produces "1–2 home" without a second reservation rule and lives in `engine_config`, so the count can change without code |
| D-b | When does session 1 end? | T: the `isStillLearning` test (no applied Swipe batch, no Eat this, no feedback) ([§4.2 property 5](2026-12-20-rec-technical.md)). L: after the first refresh or the first Eat this ([LF1](2026-12-20-rec-literature.md)). C: "session 1" then off from session 2 ([§6.5](2026-12-20-rec-competitors.md)) | T's definition: it reuses an existing, tested test and keeps the cautious mix until the user has given a real food signal. A refresh alone is not a signal |
| D-c | Is within-region fame an admission rule for familiar slots, or only a tie-break? Which threshold? | T: admits the top third ([§2.1](2026-12-20-rec-technical.md)). C: admits ≥ 80th percentile ([§6.1](2026-12-20-rec-competitors.md)). L and R1: tie-break only ([LF3](2026-12-20-rec-literature.md), [R1 §6.5 #5](2026-12-20-recommendation-rules.md)). U: fame only as a fallback ([UR4](2026-12-20-rec-users.md)) | **Known set first, fame as fallback admission (top third) only when the known set has no candidate in the band.** The simulation finds a median 15 known-cuisine mains near the top six, enough for 2 familiar slots in almost every case ([T §0.2](2026-12-20-rec-technical.md)), so fame is rarely needed; this keeps it as small as U and L ask |
| D-d | Bridge challenge level: 0, or ≤ 1? | L: level 0, at most 1 ([LF4](2026-12-20-rec-literature.md)). T: ≤ 1 ([§3.1](2026-12-20-rec-technical.md)) | **Level 0.** A familiar carrier with an unusual visible element was rated worse than either alone ([L row 10, Gmuer et al.](2026-12-20-rec-literature.md)); the bridge is the one slot where that failure mode bites. Before the level exists: not `gated` |
| D-e | Bridge closeness threshold | T: distance τ = 0.05 to start ([§3.1](2026-12-20-rec-technical.md)). C: 25th percentile of favourite-to-catalog distances ([§6.1](2026-12-20-rec-competitors.md)). L: similarity ≥ `b` ([LF4](2026-12-20-rec-literature.md)) | T's τ = 0.05 as the starting value (the measured median best bridge is 0.037, [T §0.2](2026-12-20-rec-technical.md)), tuned on the replay only, stored in `engine_config` |
| D-f | What if no bridge is good enough, or the anchored reason fails its human test? | U: no anchor, no bridge ([UR3](2026-12-20-rec-users.md)). C: fall back to the generic AC-02-18 reason ([§6.2](2026-12-20-rec-competitors.md)). T: slot falls back to top ([§3.1](2026-12-20-rec-technical.md)) | **The slot becomes a top-score pick.** A bridge without its anchor is just an unfamiliar dish; influence-style reasons are honest only when the favourite really drove the pick ([L §5, Bilgic and Mooney](2026-12-20-rec-literature.md)) |
| D-g | Empty-slot fallback order | T: any empty slot → top ([§4.2](2026-12-20-rec-technical.md)). C: bridge → familiar → top ([§6.1](2026-12-20-rec-competitors.md)). L: → top under the same cap ([LF1](2026-12-20-rec-literature.md)) | Any empty slot → top score, under the same cap. Simplest to test; with D-f the bridge already falls to top |
| D-h | Which signal triggers the "tap the dishes you've had" step? | U: R1 fails for "don't know it" reasons, or card-sort recognition < 60 % ([UR5](2026-12-20-rec-users.md)). T: rating-study familiarity AUC lower bound ≤ 0.60 ([§7.2](2026-12-20-rec-technical.md)). L: first-batch miss share, Wilson lower bound > 0.25 among ≥ 30 users ([LF8](2026-12-20-rec-literature.md)). C: non-home minus home rejection ≥ 15 points, CI excluding 0, among ≥ 30 users ([§6.3](2026-12-20-rec-competitors.md)) | **Two triggers, either fires:** T's AUC test (rating study) and C's home-vs-non-home gap (first ≥ 30 users). Both isolate a *familiarity* gap; L's miss share and U's rule are reported alongside as context. Firing only puts a PRD change in front of the owner; it does not ship anything |
| D-i | Make the home pick more specific? | U: prefer a home dish taste-close to a favourite and well known at home ([UR2](2026-12-20-rec-users.md)). T: keep the existing AC-02-11 reservation unchanged ([§4.2 property 2](2026-12-20-rec-technical.md)) | **Keep AC-02-11 unchanged in the first build**; test UR2 in the card sort and the live test. Change only if home Not-for-me > 5 % or the card-sort bar (≥ 75 % "this is home food to me") fails |
| D-j | Build an ingredient-based "nearby cuisines" set now? | L: yes, 1 − Jensen–Shannon divergence over ingredients, top-k ([LF2](2026-12-20-rec-literature.md)). T: not until the familiarity check misses; flavour centroids are useless (0.037 between centroids vs 0.107 within) ([§2.2](2026-12-20-rec-technical.md)) | **Not now.** Both agree flavour centroids must not be used; the ingredient mart waits for evidence that the known set misses |
| D-k | Fame acceptance test | T: keep fame only if it adds AUC with a CI lower bound > 0 ([§7.2](2026-12-20-rec-technical.md)). L: Spearman(percentile, eaten) CI lower bound > 0.15 and E3 still passes ([LF3](2026-12-20-rec-literature.md)) | T's incremental-AUC test **and** E3; L's Spearman is reported. Incremental AUC asks the right question: does fame add anything beyond home and favourites? |

---

## 3. Round-1 proposals: keep, change or drop

| R1 item ([§6.5](2026-12-20-recommendation-rules.md)) | Verdict | What changes | Deciding evidence |
|---|---|---|---|
| #1 Option C, staged, as the direction | **Change** | C applies from session 2; session 1 becomes the portfolio. A penalty alone cannot fix familiarity: home dishes are a median 0 of the fit top six | [T §0.2](2026-12-20-rec-technical.md); A1 |
| #2 Replace `gated` by the 0–3 challenge level; drop "rare animals" at level 3 | **Keep** | Add: the level never enters `eligible()`; one helper `challengeAllowed` serves Today, swaps and Swipe | Visibility and preparation predict rejection, and what is hard depends on the eater's experience ([L rows 10–12](2026-12-20-rec-literature.md)); [T §5](2026-12-20-rec-technical.md) |
| #3 Exempt Taste of home picks | **Keep** | — | Past experience predicts willingness ([L row 12, Hartmann et al.](2026-12-20-rec-literature.md)); home is dish-specific ([U §A.2](2026-12-20-rec-users.md)) |
| #4 Level-3 rule (lock; unlock by 3 Curious **or** 1 Want to try on a level ≥ 2 dish; then ≤ 1 per 3 days, never slot 1) | **Change** | Session 1: level ≤ 1 outside home. Unlock is per item family: a Want to try on a level-2 dish no longer unlocks level 3 | Experience is item-specific ([L LF6, row 12, Fischer and Steenbekkers](2026-12-20-rec-literature.md)); A3 |
| #5 Wikidata fame: tie-break only | **Keep, refined** | Within-region percentile, session 1, fallback admission for familiar slots only (D-c); dropped unless T's incremental-AUC test and E3 pass | [T §2.1, §7.2](2026-12-20-rec-technical.md); [L row 4](2026-12-20-rec-literature.md) |
| #6 Stretch slot (D) at stage 1, Thompson-sampled | **Change** | Exact propensities: uniform over the top M, or an ε-mix; never in session 1; needs seed logging first | Thompson sampling's propensity has no closed form; off-policy evaluation needs logged probabilities ([T §6.1, §6.3](2026-12-20-rec-technical.md)); [L LF9](2026-12-20-rec-literature.md) |
| #7 No opt-in rule in My rules (E) | **Keep** | Also: no "less interested in cuisine X" picker | [C §6.6](2026-12-20-rec-competitors.md); A10 |
| #8 Add E1–E5 to #109 as exploratory | **Keep, extended** | Replaced by the merged list in §4, recorded in plan §11 before the freeze record | [T §7](2026-12-20-rec-technical.md); [L §8](2026-12-20-rec-literature.md); [C §6](2026-12-20-rec-competitors.md) |
| Stage 2: per-dish acceptance prior, normalised within region, at about 3,000 sessions | **Keep** | — | No round-2 study argues against it; [L row 4](2026-12-20-rec-literature.md) supports the within-region normalisation |
| Label process (LLM draft without name or place, 100-row spot check, κ lower bound ≥ 0.6, 3× bias audit) | **Keep** | — | [R1 §6.2](2026-12-20-recommendation-rules.md); no round-2 objection |
| Maillard "crowd-pleaser" idea | **Keep as hypothesis** | Not built | [R1 §3, §6.3 #8](2026-12-20-recommendation-rules.md) |

Nothing from round 1 is dropped outright.

---

## 4. Merged pre-registered checks

All criteria are written before any data. Proportions get Wilson 95 % CIs; differences get the evaluation plan's
paired user-level bootstrap (10,000 resamples); per-pick rates in live data use a per-user clustered bootstrap
(2,000 resamples) ([U §C.4](2026-12-20-rec-users.md)). Everything here is **exploratory** beside the frozen primary
analysis in [`model-evaluation-plan.md`](model-evaluation-plan.md), never instead of it.

**Replay** means the deterministic run over the 34 synthetic rule personas **crossed with onboarding draws**: each
persona × 36 home regions × 10 seeded favourite triples = 12,240 first batches
([T §7.1](2026-12-20-rec-technical.md)). The personas alone are not enough: only 2 of the 34 have a favourite. This
correction applies to round 1's E1–E3 too.

### 4.1 Rule checks (replay; must hold exactly)

| ID | Check | Pass criterion | Merges |
|---|---|---|---|
| K1 | Dietary violations on every path (first batch, later sets, swaps, stretch) | exactly 0 | TF1, P1, U C.4 hard stop, LF1 |
| K2 | Taste of home kept when an eligible home dish exists | 100 % | E2, TF2, P2 |
| K3 | Level ≥ 2 outside the home slot in session 1 (`gated` until the level exists) | exactly 0 | TF3, P3, LF1 |
| K4 | Level 3 before unlock | exactly 0 | E1 |
| K5 | Level 3 for personas whose only unlock event is on a level-2 dish | exactly 0 | LF6 |
| K6 | Portfolio composition when qualifying candidates exist; ≥ 2 picks with familiarity ≥ 0.6 where ≥ 2 such dishes are eligible | composition 100 %; familiarity rule ≥ 99 % (the band can exclude a candidate); fallback rate reported per persona | LF1, TF4 |
| K7 | Bridge facts re-derived by an independent oracle | 0 false facts; share of batches with a bridge reported | TF6 |
| K8 | Bridge closeness | ≥ 90 % of personas get a bridge within the distance threshold; the rest fall back as specified | P4 |
| K9 | Culture coverage | no region below 0.5 × its eligible share where it was above under the plain ranker; and, within each persona's known set, no region's share of familiar picks below 0.5 × its eligible share | E3, TF7, P5 |
| K10 | Fit cost of the portfolio vs the plain top six | mean loss ≤ 0.02 (the jitter amplitude; simulation predicts about 0.01) | TF5 |
| K11 | Calibration (Steck KL of the batch's cuisine mix vs the target mix) | lower KL than the plain ranker for ≥ 90 % of personas (descriptive guard against all-home or all-famous) | LF5 |
| K12 | Determinism; logged-input reproduction | identical output for identical input and seed, 100 %; re-running with logged inputs and seed reproduces the logged six, 100 % | TF8, T implication 1 |
| K13 | Session boundaries | from session 2, exactly 0 portfolio-constrained slots (home guarantee and challenge rules still apply); in session 1, exactly 0 stretch (randomised) slots | C §6.5, LF9 |
| K14 | Stability after swapping one favourite (Jaccard) | reported only; baseline 0.09 | TF9 |
| K15 | `eligibility.ts` does not read the challenge field; challenge code and label prompt contain no place names | repo tests pass | T implication 5, R1 §6.2 step 6 |

### 4.2 Data checks (catalog and rating study)

| ID | Check | Pass criterion | Merges |
|---|---|---|---|
| K16 | Challenge label spot check (100 stratified rows) | Cohen's κ 95 % lower bound ≥ 0.6; no level-3 disagreement left open; regions above 3 × the catalog share of level ≥ 2 get a re-read, never an adjustment | R1 §6.2 |
| K17 | Familiarity predicts "eaten" (rating study, "Haven't had it" as ground truth) | AUC 95 % lower bound > 0.60 keeps the familiar slots; known-set eaten-rate ratio (lower bound > 1.5) reported | T §7.2, LF2 |
| K18 | Fame adds to familiarity | incremental AUC (home + favourite + fame vs home + favourite) lower bound > 0 **and** K9 passes; Spearman(percentile, eaten) reported | T §7.2, LF3 |
| K19 | Eaten-dish ranking not harmed (portfolio or C vs plain) | NDCG@6 difference, CI lower bound > −0.05 | E5, T §7.2 |
| K20 | Would-try ranking not harmed | would-try NDCG@6 difference, point estimate ≥ 0 and CI lower bound > −0.05 | E4, T §7.2, P6 |
| K21 | Bridge would-try vs other new-cuisine dishes of similar fit | non-inferior: CI lower bound > −0.10; "win" only at ≥ +0.10 with lower bound > 0 | LF4 |
| K22 | Bridge reason judged fair by raters (next annotation round) | "yes" share Wilson lower bound ≥ 0.70 over ≥ 60 pairs, two raters κ ≥ 0.4 | C §6.2 |
| K23 | Years away vs region prior (study data, not the app) | exploratory; no claim if CIs overlap | UR6 |

### 4.3 People checks (interviews with a card sort, and a 20–30 person unmoderated first-session test)

| ID | Check | Pass criterion | Merges |
|---|---|---|---|
| K24 | Batch 1 in live use | per-pick Not for me ≤ 10 % (Wilson upper ≤ 20 %); ≥ 70 % of users act positively on ≥ 1 pick; home-pick Not for me ≤ 5 %. Watch: swaps > 40 %, Milder > 15 %, Something new > 25 %. Fail: Not for me > 20 % or bridge-slot Not for me > 30 % | UR1, U §C.4 |
| K25 | Anchor effect on bridges (card sort, within subject) | median willingness (1–5) ≥ 0.5 higher with the anchor line | UR3 |
| K26 | Home specificity | ≥ 75 % of participants call the chosen home card "home food to me" | UR2 |
| K27 | Familiar neighbours recognised | ≥ 70 % "eaten or know it"; gap between well- and less-documented cuisines ≤ 20 points (descriptive, with CIs) | UR4 |
| K28 | Rules visibly kept | ≥ 6 of 8 participants with a rule say unprompted that the picks respect it | UR7 |
| K29 | Owner pilot first impression | three validated items (variety, liked, fitted my preference) on 1–5 plus "Was any pick off-putting?"; descriptive baseline only | LF7 |
| K30 | Unfamiliarity proxy (first 30 users) | if detail-open before acting is ≥ 10 points higher on bridges than on familiar picks (CI excluding 0), add a one-line "what it is" to the bridge reason | C §6.4 |
| K31 | Trigger for "tap the dishes you've had" (D-h) | fires if K17's AUC lower bound ≤ 0.60, **or** non-home minus home first-session rejection ≥ 15 points with CI excluding 0 (≥ 30 users). Context reported: miss share (LF8), "don't know it" reasons (UR5) | T §7.2, C §6.3, LF8, UR5 |
| K32 | Segments | inferred from behaviour; batch-1 metrics per segment only at ≥ 30 users per segment | UR8 |

**Counting.** The five documents state 47 criteria: E1–E5 (5); TF1–TF9 (9); T's log-reproduction, familiarity-AUC,
fame-AUC and portfolio no-harm tests (4); LF1–LF9 (9); P1–P6 (6); C's bridge-reason, trigger, detail-open and
session-2 tests (4); UR1–UR8 (8, with UR1 carrying the C.4 bands); R1 §6.2's spot-check and no-place-names tests (2).
They reduce to the **32 checks** above. The stretch slot is judged later by replay or IPW against criteria in its own
plan ([T §6](2026-12-20-rec-technical.md), [R1 §5](2026-12-20-recommendation-rules.md)).

---

## 5. Small engineering items

None of these touches `eligible()`. Items marked **live-DB** need a migration and an owner-merged PR (CLAUDE.md
workflow). Sizes are from [T §8](2026-12-20-rec-technical.md).

| # | Item | Size | Where | Note |
|---|---|---|---|---|
| S1 | Log `seed` (once per session), `snapshot_id` (once per session), `slot_kind` (home / familiar / bridge / top / stretch), `band_size`, `propensity` (null unless randomised) in each `today_sessions.picks` element and in `picks_shown` props | S | `apps/web/src/server/today/picks.ts` | **Build first**: logs cannot be backfilled. `picks` is jsonb with only a length check, so no migration. Write to `app_events` too, because `today_sessions` is deleted on Start over and `app_events` is kept ([T §6.2](2026-12-20-rec-technical.md)) |
| S2 | dbt model `fct_pick_exposure`: one row per (session, slot), outcomes joined, not copied | S | `pipeline/dbt` | Depends on S1 |
| S3 | Within-region fame percentile column | S–M | dbt mart + migration (**live-DB**) | Unmatched dishes count as lowest |
| S4 | Move `TODAY_CONSTANTS` and the new keys (slot list, λ, z, τ, μ, first-session thresholds, `a0`, `b0`, `w0`, caps) into `engine_config` with a version bump | S | `profile/config.ts` | Tuned on development users only (plan §4) |
| S5 | Portfolio re-ranker replacing steps 5–6 of `rankToday` only when `isStillLearning` | M | `engine/today/rank-today.ts` | About 15 unit tests; existing AC-02-11/12 tests must pass unchanged |
| S6 | Replay harness: personas × 36 homes × 10 favourite triples | M | `npm run test:catalog`, safety fixtures | Runs K1–K14 |
| S7 | Bridge selection, a `{ kind: "bridge", dishName, fact }` variant of `reasonLink()`, and the fact oracle | M | `engine/today/`, `templates/why-this.ts` | The AI reason (08) receives only the verified fact |
| S8 | `fit_sd` and the uncertainty band | S (M if stored) | `profile/profile.ts`; snapshot jsonb | No migration if kept inside the existing snapshot column |
| S9 | `dishes.challenge_level` (+ `_source`, `_version`), label run, `challengeAllowed(level, openness, context)` shared by `rankToday`, `swapOptions` and `buildBatch`; openness as a pure function over `swipe_actions` and `user_signals` | M | dbt, migration (**live-DB**), `engine/today/`, `swipe/batch.ts` | Openness stores nothing new, so undo stays exact (AC-04-15) |
| S10 | "Opened detail sheet before acting" as an analytics property on existing events | S | events in features 02/03 | **Needs owner sign-off under feature 11** ([C §6.4](2026-12-20-rec-competitors.md)) |
| S11 | `docs/known-issues.md` entry "`isGated` is unused" | XS | docs | Partly out of date (Swipe uses it since #46); resolved by S9 ([R1 §6.4](2026-12-20-recommendation-rules.md)) |
| S12 | Only if K31 fires: `user_exposures(user_id, dish_id, created_at, undone_at)` with RLS and a Start-over rule | S–M | migration (**live-DB**) | Feeds familiarity only, never `user_signals` ([T §2.3](2026-12-20-rec-technical.md)) |

Build order: S1 → S3 and S4 → S5 with S6 → S7 → S8; S9 after the owner signs the challenge level; S2 any time after S1
([T §8](2026-12-20-rec-technical.md)).

---

## 6. Decisions for the owner

Each item has the default we would take and why. Duplicates across the five documents are merged; the source
decision numbers are listed so nothing is lost.

1. **Direction: session-1 portfolio, then option C, then a stretch slot (~30 users) and a per-dish prior (~3,000
   sessions).** Default **yes**. All four round-2 studies endorse the portfolio (A1) and none argues against C after
   session 1. *Merges R1 #1, C #1, U UR1, L LF1.*
2. **Slot list `[home, familiar, familiar, bridge, top, top]` in `engine_config`, inside the uncertainty band.**
   Default **yes**. It yields 1–2 home picks without a second rule and can be changed without code (D-a); the band
   makes explicit what the jitter does by accident today ([T §1.2](2026-12-20-rec-technical.md)).
3. **Session 1 ends when `isStillLearning` turns false** (first applied Swipe batch, Eat this or feedback). Default
   **yes**: an existing, tested definition, and a refresh alone is not a food signal (D-b).
4. **Replace `gated` with the 0–3 challenge level and the R1 rubric, dropping "rare animals".** Default **yes**,
   `gated` derived as level ≥ 2 during the migration. A live-DB PR for the owner. *R1 #2.*
5. **Taste of home is exempt from every challenge penalty and cap.** Default **yes**. *R1 #3.*
6. **Challenge caps.** Default: session 1, level ≤ 1 outside home and level 0 for the bridge; from session 2, at most
   one level ≥ 2 per set and never slot 1; level 3 locked until the user unlocks it with 3 Curious swipes (as
   AC-03-03) or a Want to try / Eat this on a level-3 dish, then at most 1 per 3 local days. Why: experience is
   item-specific, so a level-2 action should not unlock level 3 ([L LF6](2026-12-20-rec-literature.md)). *Merges R1
   #4, L LF6, D-d.*
7. **Fame.** Default: never in the score; within-region percentile (top third) only fills a familiar slot when the
   known set has no candidate, session 1 only; dropped unless K18 passes. Why: the simulation shows known cuisines
   almost always suffice, and raw fame medians differ 4 vs 27 between regions. *Merges R1 #5, C #2 (threshold P),
   D-c, D-k.*
8. **Bridge rule.** Default: τ = 0.05 to start, tuned on the replay; a verifiable shared fact is required; the reason
   names the favourite and states only that fact; if there is no such dish, the slot becomes a top pick. *Merges C #2
   (distance D), C #3, U UR3, D-e, D-f.*
9. **Confirm the reading of AC-08-13:** a bridge fact about a favourite the user named is not an inferred flavour lean,
   so it is allowed while the user is still learning. Default **yes** ([T §3.2](2026-12-20-rec-technical.md)).
10. **"Tap the dishes you've had" step.** Default **off**. Add it only if K31 fires, and then as a PRD change
    (feature 01 lists "a grid of 12 iconic dishes" as out of scope): one optional screen, 8 dishes at most one per
    cuisine region, multi-select, Skip always visible, stored as familiarity only. *Merges U UR5, T §2.3 and
    implication 7, L LF8, C #4, D-h; this item appeared in all four round-2 studies.*
11. **Home pick choice stays as AC-02-11 for the first build.** Default **yes**; revisit if K24's home bar or K26
    fails. Why: smallest change, and existing tests keep guarding it (D-i).
12. **Stretch slot at stage 1 with exact propensities (uniform over the top M, or an ε-mix), only after unlock, never
    in session 1.** Default **yes**. Why: plain Thompson sampling cannot be evaluated off-policy from our logs
    ([T §6.3](2026-12-20-rec-technical.md)). *Changes R1 #6; merges L LF9.*
13. **No new controls:** no "adventurous" opt-in rule and no "less interested in cuisine X" picker. Default **yes**.
    *Merges R1 #7, C §6.6.*
14. **Record §4's 32 checks in evaluation plan §11 as exploratory before the freeze record (frozen verdict
    unchanged).** Default **yes**. *Extends R1 #8.*
15. **Analytics additions:** S1's fields and S10's "opened detail sheet before acting" property. Default **yes**, with
    the feature 11 change written and signed by the owner. The off-putting question and the three first-impression
    items (K29) are asked only inside the consented study, not in the production app. *Merges C #5, L LF7, U §C.4.*
16. **Build order S1 → S3/S4 → S5/S6 → S7 → S8, then S9.** Default **yes**: logging first because it cannot be
    backfilled; S3 and S9 are live-DB PRs the owner merges.
17. **People research (U appendix C):** 6–8 interviews with a 12-card sort, then a 20–30 person unmoderated
    first-session test once S5 is live. Default **yes**, with the AC-11-29 to AC-11-33 study rules; notes stay outside
    the repo. Add the bridge-reason pairs (K22) to the next annotation round.
18. **"Show that rules were applied" line above batch 1.** Default **not now**: rely on the per-card diet tags
    (AC-02-14) and test it with K28 first; any new line goes through `docs/DESIGN.md`. *U UR7.*
19. **Ingredient-based "nearby cuisines" mart.** Default **not now**; build only if K17 fails (D-j).

---

## 7. Gaps and open risks

- **Peckish.** The simulation and the portfolio were specified for mains at Hungry ([T §0.2](2026-12-20-rec-technical.md)).
  At Peckish, snacks and small plates rank above every main (AC-02-05). Default: the portfolio runs on the
  role-allowed pool unchanged; the replay must include Peckish draws.
- **No direct precedent.** No study or product tests a portfolio first slate for food
  ([L §7.3](2026-12-20-rec-literature.md), [C finding 10](2026-12-20-rec-competitors.md)). Flavour-principle studies
  used sauces in a lab; disgust evidence is almost all about insects; exposure studies are mostly about children
  tasting ([L §7.3](2026-12-20-rec-literature.md)).
- **Unappealing first pick is untested.** Neither our interviews nor public user voice describe one
  ([U G1, §B.2](2026-12-20-rec-users.md)); only the unmoderated test (K24) can measure it.
- **Narrow interview sample.** Five of seven participants share one broad home background; P4–P7 are AI-generated
  notes and weaker evidence ([U §A.1, G5](2026-12-20-rec-users.md)).
- **Power.** With about 20 raters only NDCG differences of about 0.06–0.13 are detectable; "inconclusive" is the
  likely verdict at the MUI ([T §7.2](2026-12-20-rec-technical.md)). At n = 25 users the live test can confirm "not
  bad" but cannot compare two first-batch designs ([U §C.4](2026-12-20-rec-users.md)).
- **Exact ingredient sharing is rare** (9 % of nearest cross-region pairs), so shared flavour leans and textures will
  carry most bridge reasons ([T §3.2](2026-12-20-rec-technical.md)).
- **"Not for me" mixes "don't like it" and "don't know it"** ([C §4.3](2026-12-20-rec-competitors.md)); K30 is a proxy,
  not a fix.
