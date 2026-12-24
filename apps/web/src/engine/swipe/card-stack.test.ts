// Issue #243: the swipe card stack. Spec: docs/features/12-taste-model.md AC-12-10 (build order, steps 0-7) and
// AC-12-11 (onboarding and later-batch compositions); docs/features/03-swipe.md AC-03-03 (gated and bitter-led
// unlock), AC-03-04 (short pool, out of cards), AC-03-30 (cards come from the stack), AC-03-32 (No impression
// cooldown, re-ask limit, replacement in onboarding, switch to staples). Dietary safety: card-stack-safety.test.ts.
//
// Public interface these tests expect (new module ./card-stack; the old ./batch is not touched):
//   buildBatch(input: BuildBatchInput): { cards: readonly { version_id: string; slot: string }[]; outOfCards: boolean }
//   BuildBatchInput = {
//     kind: "onboarding" | "batch"; seed: string; now: string (ISO);
//     homes: readonly string[];                       // the user's home countries, in order (AC-12-01)
//     events: readonly { at: string; event: TasteEvent }[];  // the user's stored events, oldest first; the profile
//                                                     // is their replay (AC-12-08, #242 wiring note 3)
//     catalog: ReadonlyMap<string, row>;              // the full catalog, not only the pool (#242 wiring note 2)
//     isEligible: (row) => boolean;                   // the shared eligibility function (07)
//     homeTierScore: (row) => number;                 // feature 12 open question 1; unused for a China home
//     inBatch?: readonly { version_id: string; answer: Answer }[];  // this batch so far (pending, not applied)
//   }
//   `cards` is the rest of the batch (after inBatch). `slot` is the 03 `stack_slot` value for the five named slots:
//   "easy_yes" | "coverage" | "twin" | "ceiling" | "surprise".
//
// The user's home is CN, so home P(eaten) is 0.9 x pop_home_CN (owner instruction 2026-12-24) and no tier score
// number is needed; NO_TIER_SCORE returns 0, so a Chinese dish scored by the tier (wrongly) would fail the gate.
// Synthetic fixture only (tests/taste/fixtures.ts); arithmetic in .agent-handoff/243/tests.md.
import { describe, expect, it } from "vitest";

import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import { createProfile, pEaten, replay, type Answer, type TasteEvent, type TasteProfile } from "../taste";
import {
  STACK_BITTER,
  STACK_DISHES,
  STACK_FAV,
  STACK_FAV_TWINS,
  STACK_GATED,
  STACK_HOME,
  STACK_LOW_GLOBAL,
  STACK_LOW_HOME,
  STACK_NEVER,
  STACK_NO,
  STACK_NONHOME,
  STACK_NOT_MEAL,
  STACK_VERSION_COMMON,
  STACK_VERSION_OTHER,
  catalogOf,
  dish,
  slotDifferences,
  toEligibilityDish,
  type SyntheticCatalog,
  type SyntheticDish,
} from "../../../tests/taste/fixtures";
import { buildBatch } from "./card-stack";

const HOMES = ["CN"] as const;
const NOW = "2026-12-24T12:00:00.000Z";
const DAY_MS = 86_400_000;
const T0 = Date.parse("2026-01-01T12:00:00.000Z");
const day = (n: number): string => new Date(T0 + n * DAY_MS).toISOString();
const SEEDS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];

type Dated = { readonly at: string; readonly event: TasteEvent };
type InBatch = { readonly version_id: string; readonly answer: Answer };

const asRow = (d: unknown): SyntheticDish => d as SyntheticDish;
const NO_RULES = (d: unknown): boolean => eligible(toEligibilityDish(asRow(d)), makeRules()).ok;
const NO_TIER_SCORE = (): number => 0;

interface Opts {
  kind?: "onboarding" | "batch";
  seed?: string;
  now?: string;
  events?: readonly Dated[];
  dishes?: readonly SyntheticDish[];
  inBatch?: readonly InBatch[];
}

function run(o: Opts = {}) {
  const catalog = catalogOf(o.dishes ?? STACK_DISHES);
  return buildBatch({
    kind: o.kind ?? "onboarding",
    seed: o.seed ?? "seed",
    now: o.now ?? NOW,
    homes: HOMES,
    events: o.events ?? [],
    catalog,
    isEligible: NO_RULES,
    homeTierScore: NO_TIER_SCORE,
    inBatch: o.inBatch ?? [],
  });
}

const ids = (r: ReturnType<typeof run>): string[] => r.cards.map((c) => c.version_id);

function profileOf(events: readonly Dated[], catalog: SyntheticCatalog): TasteProfile {
  return replay(createProfile({ home_countries: HOMES }), events.map((e) => e.event), catalog);
}

const at = (n: number, event: TasteEvent): Dated => ({ at: day(n), event });
const fav = (d: SyntheticDish, n = -100): Dated => at(n, { kind: "favourite", version_id: d.version_id });
const ans = (d: SyntheticDish, answer: Answer, n = -100): Dated => at(n, { kind: "answer", version_id: d.version_id, answer });

function expectNoAdjacentFamilyOrCountry(cardIds: readonly string[], catalog: SyntheticCatalog): void {
  for (let i = 1; i < cardIds.length; i += 1) {
    const a = catalog.get(cardIds[i - 1]) as SyntheticDish;
    const b = catalog.get(cardIds[i]) as SyntheticDish;
    expect(a.country, `country at positions ${i - 1} and ${i}`).not.toBe(b.country);
    expect(a.family, `family at positions ${i - 1} and ${i}`).not.toBe(b.family);
  }
}

const countSlots = (r: ReturnType<typeof run>, slot: string): number => r.cards.filter((c) => c.slot === slot).length;

// ---------------------------------------------------------------------------------------------------------------

describe("batch length and output (AC-03-30, AC-03-04)", () => {
  it("onboarding builds ONBOARDING_CARDS distinct cards from a large pool", () => {
    const r = run({ events: [fav(STACK_FAV)] });
    expect(r.outOfCards).toBe(false);
    expect(r.cards).toHaveLength(K.ONBOARDING_CARDS);
    expect(new Set(ids(r)).size).toBe(K.ONBOARDING_CARDS);
  });

  it("a later batch has SWIPE_BATCH_SIZE distinct cards", () => {
    const r = run({ kind: "batch", events: [fav(STACK_FAV)] });
    expect(r.cards).toHaveLength(K.SWIPE_BATCH_SIZE);
    expect(new Set(ids(r)).size).toBe(K.SWIPE_BATCH_SIZE);
  });

  it("is deterministic for a seed", () => {
    for (const kind of ["onboarding", "batch"] as const) {
      const a = run({ kind, seed: "fixed", events: [fav(STACK_FAV)] });
      const b = run({ kind, seed: "fixed", events: [fav(STACK_FAV)] });
      expect(b).toEqual(a);
    }
  });

  it("with fewer passing dishes than the batch length, the batch is every passing dish", () => {
    const pool = [STACK_NONHOME[0], STACK_NONHOME[1], STACK_HOME[0]];
    const r = run({ dishes: pool });
    expect(r.outOfCards).toBe(false);
    expect(ids(r).sort()).toEqual(pool.map((d) => d.version_id).sort());
  });

  it("with no passing dish, the out-of-cards state is returned (AC-03-20)", () => {
    const pool = [STACK_NONHOME[0], STACK_NONHOME[1]];
    const r = run({ kind: "batch", dishes: pool, events: pool.map((d) => ans(d, "would_order")) });
    expect(r.cards).toEqual([]);
    expect(r.outOfCards).toBe(true);
  });
});

describe("step 0 filters (AC-12-10, AC-03-30)", () => {
  it("never shows a non-meal, locked gated, locked bitter-led, below-gate or non-common-version row, nor an answered dish", () => {
    for (const seed of SEEDS) {
      const r = run({ seed, events: [fav(STACK_FAV)] });
      const shown = new Set(ids(r));
      for (const d of STACK_NEVER) expect(shown.has(d.version_id), `${d.version_id} (seed ${seed})`).toBe(false);
      expect(shown.has(STACK_FAV.version_id)).toBe(false);
    }
  });

  it("meal-eligible only: a non-meal dish is left out even when the pool is short", () => {
    const r = run({ dishes: [STACK_NOT_MEAL, STACK_NONHOME[0], STACK_NONHOME[1]] });
    expect(ids(r).sort()).toEqual([STACK_NONHOME[0].version_id, STACK_NONHOME[1].version_id].sort());
  });

  it("one per concept, the common version (is_common_version)", () => {
    const r = run({ dishes: [STACK_VERSION_COMMON, STACK_VERSION_OTHER, STACK_NONHOME[0]] });
    expect(ids(r)).toContain(STACK_VERSION_COMMON.version_id);
    expect(ids(r)).not.toContain(STACK_VERSION_OTHER.version_id);
  });

  it("after Not the version I know, the concept is re-asked with the chosen version only (AC-12-05)", () => {
    const events = [
      at(-10, {
        kind: "answer",
        version_id: STACK_VERSION_COMMON.version_id,
        answer: "wouldnt_order",
        chips: [{ kind: "not_my_version", other_version_id: STACK_VERSION_OTHER.version_id }],
      }),
    ];
    const r = run({ kind: "batch", events, dishes: [STACK_VERSION_COMMON, STACK_VERSION_OTHER, STACK_NONHOME[0]] });
    expect(ids(r)).toContain(STACK_VERSION_OTHER.version_id);
    expect(ids(r)).not.toContain(STACK_VERSION_COMMON.version_id);
  });

  it("not answered: a dish with a live answer never returns; the others in the short pool do", () => {
    const pool = [STACK_NONHOME[0], STACK_NONHOME[1], STACK_NONHOME[2]];
    const r = run({ kind: "batch", dishes: pool, events: [ans(STACK_NONHOME[0], "would_order")] });
    expect(ids(r).sort()).toEqual([STACK_NONHOME[1].version_id, STACK_NONHOME[2].version_id].sort());
  });

  describe("Don't show again: the dish and its twins are filtered out (AC-12-05), looked up in the full catalog", () => {
    const base = {
      country: "SN",
      family: "rice_fish",
      pattern: "tomato_fish",
      carrier: "rice_bed",
      main: "fish",
      aroma: ["tomato", "tamarind"] as [string, string],
      format: "plate_shared",
      pop_global: 0.9,
    };
    const EXC = dish({ ...base, id: "snfish/common" });
    // Differs only in format: overlap 4.7 / 5.0 = 0.94, closeness 1, sim 0.5 x 1 + 0.5 x 0.94 = 0.97 >= TWIN_SIM.
    const EXC_TWIN = dish({ ...base, id: "snfish_twin/common", format: "bowl_rice" });
    const pool = [EXC, EXC_TWIN, STACK_NONHOME[0], STACK_NONHOME[1]];

    it("the twin of an excluded dish never shows", () => {
      const events = [
        at(-5, { kind: "answer", version_id: EXC.version_id, answer: "wouldnt_order", chips: [{ kind: "dont_show_again" }] }),
      ];
      const r = run({ kind: "batch", dishes: pool, events });
      expect(ids(r)).not.toContain(EXC_TWIN.version_id);
      expect(ids(r)).not.toContain(EXC.version_id);
    });

    it("control: a plain Wouldn't order excludes nothing, so the twin shows (short pool)", () => {
      const r = run({ kind: "batch", dishes: pool, events: [ans(EXC, "wouldnt_order", -5)] });
      expect(ids(r)).toContain(EXC_TWIN.version_id);
    });
  });

  describe("No impression cooldown and re-ask limit (AC-03-32)", () => {
    // D: CN tofu, 0.9 x pop_home_CN 0.90 = 0.81 before adjustment. B1..B6: other CN tofu rows, answered Crave
    // (each x1.3 on (CN, tofu)), used only to keep D above the batch gate after several No impressions.
    const D = dish({
      id: "cntofu/common",
      country: "CN",
      family: "tofu",
      pattern: "cn_tofu_pat",
      carrier: "braise_sauce",
      main: "tofu",
      aroma: ["douban", "garlic"],
      format: "bowl_rice",
      pop_home_CN: 0.9,
    });
    const BOOSTS = Array.from({ length: 6 }, (_, i) =>
      dish({
        id: `cntofu_b${i}/common`,
        country: "CN",
        family: "tofu",
        pattern: `cn_tofu_boost_${i}`,
        carrier: "dry_stirfry",
        main: "tofu",
        aroma: ["garlic", "soy"],
        format: "plate_shared",
        pop_home_CN: 0.5,
      }),
    );
    const pool = [D, ...BOOSTS, STACK_NONHOME[0], STACK_NONHOME[1]];
    const catalog = catalogOf(pool);
    const ni = (n: number): Dated => at(n, { kind: "answer", version_id: D.version_id, answer: "no_impression" });
    const boosts = BOOSTS.map((b, i) => ans(b, "crave", -30 + i));
    const shownAt = (now: string, events: readonly Dated[]) => ids(run({ kind: "batch", dishes: pool, now, events }));
    const pD = (events: readonly Dated[]) => pEaten(D, profileOf(events, catalog), NO_TIER_SCORE);

    it("is hidden 30 days after a No impression (P 0.81 x 0.5 = 0.405 still passes the gate)", () => {
      const events = [ni(0)];
      expect(pD(events)).toBeCloseTo(0.405, 9);
      expect(pD(events)).toBeGreaterThanOrEqual(K.P_GATE_BATCH);
      const shown = shownAt(day(30), events);
      expect(shown).not.toContain(D.version_id);
      expect(shown).toContain(STACK_NONHOME[0].version_id);
    });

    it("returns after NO_IMPRESSION_COOLDOWN_DAYS (61 days later)", () => {
      expect(shownAt(day(61), [ni(0)])).toContain(D.version_id);
    });

    it("returns early after a sign the user has eaten it (saved to Want to eat): 0.405 x 1.3 = 0.5265", () => {
      const events = [ni(0), at(10, { kind: "saved", version_id: D.version_id })];
      expect(pD(events)).toBeCloseTo(0.5265, 9);
      expect(shownAt(day(20), events)).toContain(D.version_id);
    });

    it("can be re-asked a second time (2 No impressions, 61 days after the last): P capped at 0.95", () => {
      const events = [...boosts, ni(0), ni(61)];
      expect(pD(events)).toBeCloseTo(0.95, 9); // 0.81 x 1.3^6 x 0.5^2 = 0.977... -> P_CAP
      expect(shownAt(day(122), events)).toContain(D.version_id);
    });

    it("is never re-asked after NO_IMPRESSION_MAX_REASKS re-asks (3 No impressions), even a year later", () => {
      const events = [...boosts, ni(0), ni(61), ni(122)];
      expect(pD(events)).toBeCloseTo(0.48871441125, 9); // 0.81 x 4.826809 x 0.125
      expect(pD(events)).toBeGreaterThanOrEqual(K.P_GATE_BATCH);
      const shown = shownAt(day(400), events);
      expect(shown).not.toContain(D.version_id);
      expect(shown).toContain(STACK_NONHOME[0].version_id);
    });
  });
});

describe("step 1 familiarity gate (AC-12-10)", () => {
  it("onboarding: every card has P(eaten) >= P_GATE_ONBOARDING", () => {
    const catalog = catalogOf(STACK_DISHES);
    const events = [fav(STACK_FAV)];
    const p = profileOf(events, catalog);
    for (const seed of SEEDS) {
      for (const c of run({ seed, events }).cards) {
        const d = catalog.get(c.version_id) as SyntheticDish;
        expect(pEaten(d, p, NO_TIER_SCORE), `${c.version_id} (seed ${seed})`).toBeGreaterThanOrEqual(K.P_GATE_ONBOARDING);
      }
    }
  });

  it("onboarding: rows just under the gate stay out of a short pool (0.595 and 0.54), a row at 0.63 shows", () => {
    const r = run({ dishes: [STACK_LOW_GLOBAL, STACK_LOW_HOME, STACK_NONHOME[0]] });
    expect(ids(r)).toEqual([STACK_NONHOME[0].version_id]);
  });

  it("the gate reads P(eaten) after the personal adjustment: 0.7 x 0.80 = 0.56 out; x1.3 = 0.728 after a Crave in the family", () => {
    const grill = { country: "TH", family: "grill", carrier: "grill_dry", main: "pork", aroma: ["lemongrass", "garlic"] as [string, string], format: "plate_shared" };
    const TARGET = dish({ ...grill, id: "thgrill2/common", pattern: "th_grill_a", pop_global: 0.8 });
    const ANSWERED = dish({ ...grill, id: "thgrill3/common", pattern: "th_grill_b", pop_global: 0.8 });
    const pool = [TARGET, ANSWERED, STACK_NONHOME[0], STACK_NONHOME[1]];
    expect(ids(run({ dishes: pool }))).not.toContain(TARGET.version_id);
    expect(ids(run({ dishes: pool, events: [ans(ANSWERED, "crave")] }))).toContain(TARGET.version_id);
  });

  it("later batches: only the surprise card may be under P_GATE_BATCH, and there is one surprise", () => {
    const LOW = ["AU", "CA", "DE"].map((country, i) =>
      dish({
        id: `low${i}/common`,
        country,
        family: `low_fam_${i}`,
        pattern: `low_pat_${i}`,
        carrier: "broth",
        main: "beef",
        aroma: [`low_a${i}`, `low_b${i}`],
        format: "bowl_soup",
        pop_global: 0.5, // 0.7 x 0.5 = 0.35 < 0.4
      }),
    );
    const dishes = [...STACK_DISHES, ...LOW];
    const catalog = catalogOf(dishes);
    const events = [fav(STACK_FAV)];
    const p = profileOf(events, catalog);
    for (const seed of SEEDS) {
      const r = run({ kind: "batch", seed, dishes, events });
      expect(countSlots(r, "surprise"), `seed ${seed}`).toBe(1);
      for (const c of r.cards) {
        const v = pEaten(catalog.get(c.version_id) as SyntheticDish, p, NO_TIER_SCORE);
        if (v < K.P_GATE_BATCH) expect(c.slot, `${c.version_id} (seed ${seed})`).toBe("surprise");
      }
    }
  });
});

describe("gated and bitter-led dishes unlock after GATED_UNLOCK Crave or Would order answers (AC-03-03, AC-12-15)", () => {
  const answered = STACK_NONHOME.slice(10, 14);
  const PLAIN = STACK_NONHOME[5];
  const pool = [STACK_GATED, STACK_BITTER, PLAIN, ...answered];
  const shown = (events: readonly Dated[]) => ids(run({ kind: "batch", dishes: pool, events }));

  it("locked with 2 loved answers", () => {
    const s = shown([ans(answered[0], "crave"), ans(answered[1], "would_order")]);
    expect(s).toContain(PLAIN.version_id);
    expect(s).not.toContain(STACK_GATED.version_id);
    expect(s).not.toContain(STACK_BITTER.version_id);
  });

  it("Wouldn't order and No impression do not count toward the unlock", () => {
    const s = shown([
      ans(answered[0], "crave"),
      ans(answered[1], "would_order"),
      ans(answered[2], "wouldnt_order"),
      ans(answered[3], "no_impression"),
    ]);
    expect(s).not.toContain(STACK_GATED.version_id);
    expect(s).not.toContain(STACK_BITTER.version_id);
  });

  it("open with 3 loved answers", () => {
    const s = shown([ans(answered[0], "crave"), ans(answered[1], "would_order"), ans(answered[2], "would_order")]);
    expect(s).toContain(STACK_GATED.version_id);
    expect(s).toContain(STACK_BITTER.version_id);
  });
});

describe("onboarding composition (AC-12-11) and order (AC-12-10 steps 5-6)", () => {
  const catalog = catalogOf(STACK_DISHES);

  it("1 easy yes first, from a home country; 6 coverage, 2 twins, 1 ceiling", () => {
    for (const seed of SEEDS) {
      const r = run({ seed, events: [fav(STACK_FAV)] });
      expect(r.cards[0]?.slot, `seed ${seed}`).toBe("easy_yes");
      expect((catalog.get(r.cards[0].version_id) as SyntheticDish).country).toBe("CN");
      expect(countSlots(r, "easy_yes")).toBe(1);
      expect(countSlots(r, "coverage")).toBe(6);
      expect(countSlots(r, "twin")).toBe(2);
      expect(countSlots(r, "ceiling")).toBe(1);
    }
  });

  it("twin cards differ from the favourite in exactly one layer-3 slot (step 3)", () => {
    const twinIds = new Set(STACK_FAV_TWINS.map((d) => d.version_id));
    for (const seed of SEEDS) {
      const twins = run({ seed, events: [fav(STACK_FAV)] }).cards.filter((c) => c.slot === "twin");
      for (const c of twins) {
        expect(twinIds.has(c.version_id), `${c.version_id} (seed ${seed})`).toBe(true);
        expect(slotDifferences(catalog.get(c.version_id) as SyntheticDish, STACK_FAV)).toBe(1);
      }
    }
  });

  it("never two of the same family or country in a row", () => {
    for (const seed of SEEDS) expectNoAdjacentFamilyOrCountry(ids(run({ seed, events: [fav(STACK_FAV)] })), catalog);
  });

  it("at most HOME_CARD_MAX home cards and at least NONHOME_COVERAGE_MIN non-home coverage cards, home-heavy pool", () => {
    const dishes = [...STACK_HOME, ...STACK_NONHOME.slice(0, 3), STACK_FAV, ...STACK_FAV_TWINS];
    const cat = catalogOf(dishes);
    for (const seed of SEEDS) {
      const r = run({ seed, dishes, events: [fav(STACK_FAV)] });
      const home = r.cards.filter((c) => (cat.get(c.version_id) as SyntheticDish).country === "CN");
      const nonHomeCoverage = r.cards.filter(
        (c) => c.slot === "coverage" && (cat.get(c.version_id) as SyntheticDish).country !== "CN",
      );
      expect(home.length, `seed ${seed}`).toBeLessThanOrEqual(K.HOME_CARD_MAX);
      expect(nonHomeCoverage.length, `seed ${seed}`).toBeGreaterThanOrEqual(K.NONHOME_COVERAGE_MIN);
    }
  });
});

describe("later-batch composition (AC-12-11)", () => {
  const catalog = catalogOf(STACK_DISHES);
  // Latest Crave or Wouldn't order: STACK_NO (Wouldn't order, after the favourite and a Crave).
  const events = [fav(STACK_FAV, -30), ans(STACK_NONHOME[0], "crave", -20), ans(STACK_NO, "wouldnt_order", -10)];

  it("2 coverage, 1 twin, 1 surprise, 5 cards in all", () => {
    for (const seed of SEEDS) {
      const r = run({ kind: "batch", seed, events });
      expect(r.cards, `seed ${seed}`).toHaveLength(K.SWIPE_BATCH_SIZE);
      expect(countSlots(r, "coverage")).toBe(2);
      expect(countSlots(r, "twin")).toBe(1);
      expect(countSlots(r, "surprise")).toBe(1);
    }
  });

  it("the twin is a twin of the latest Crave or Wouldn't order (one slot from STACK_NO)", () => {
    for (const seed of SEEDS) {
      const twin = run({ kind: "batch", seed, events }).cards.find((c) => c.slot === "twin");
      expect(twin, `seed ${seed}`).toBeDefined();
      expect(slotDifferences(catalog.get((twin as { version_id: string }).version_id) as SyntheticDish, STACK_NO)).toBe(1);
    }
  });

  it("never two of the same family or country in a row", () => {
    for (const seed of SEEDS) expectNoAdjacentFamilyOrCountry(ids(run({ kind: "batch", seed, events })), catalog);
  });
});

describe("step 2 coverage: a value is covered after 2 answered dishes (AC-12-10)", () => {
  const cov = { pattern: "cov_pat", carrier: "cov_car", main: "cov_main", aroma: ["cov_a", "cov_b"] as [string, string], pop_global: 0.9 };
  const AN1 = dish({ ...cov, id: "cov_an1/common", country: "UY", family: "cov_f1", format: "bowl_rice" });
  const AN2 = dish({ ...cov, id: "cov_an2/common", country: "PY", family: "cov_f2", format: "bowl_soup" });
  // Same pattern, carrier, main and sources as AN1 and AN2 (all covered); differs from each in format and texture.
  const COVERED = dish({ ...cov, id: "cov_dish/common", country: "BO", family: "cov_f3", format: "handheld", crisp: "fried_coating" });
  const dishes = [AN1, AN2, COVERED, ...STACK_NONHOME.slice(6, 12)];

  it("a dish whose values are all covered is never a coverage card while uncovered dishes remain", () => {
    for (const seed of SEEDS) {
      const r = run({ kind: "batch", seed, dishes, events: [ans(AN1, "would_order", -20), ans(AN2, "would_order", -10)] });
      const coverage = r.cards.filter((c) => c.slot === "coverage").map((c) => c.version_id);
      expect(coverage, `seed ${seed}`).toHaveLength(2);
      expect(coverage).not.toContain(COVERED.version_id);
    }
  });
});

describe("No impression inside a batch (AC-12-10 step 7, AC-03-32)", () => {
  const catalog = catalogOf(STACK_DISHES);
  const events = [fav(STACK_FAV)];

  it(`after NOIMP_STREAK No impressions in a row, the next card is a home staple with P(eaten) >= STAPLE_P`, () => {
    const p = profileOf(events, catalog);
    const inBatch = STACK_NONHOME.slice(0, K.NOIMP_STREAK).map((d) => ({ version_id: d.version_id, answer: "no_impression" as const }));
    for (const seed of SEEDS) {
      const r = run({ seed, events, inBatch });
      const next = catalog.get(r.cards[0]?.version_id as string) as SyntheticDish;
      expect(next.country, `seed ${seed}`).toBe("CN");
      expect(pEaten(next, p, NO_TIER_SCORE)).toBeGreaterThanOrEqual(K.STAPLE_P);
    }
  });

  it("in onboarding a No impression does not count toward the 10 cards: the stack draws a replacement", () => {
    const inBatch: InBatch[] = [
      { version_id: STACK_NONHOME[0].version_id, answer: "would_order" },
      { version_id: STACK_NONHOME[1].version_id, answer: "no_impression" },
      { version_id: STACK_NONHOME[2].version_id, answer: "crave" },
      { version_id: STACK_NONHOME[3].version_id, answer: "wouldnt_order" },
    ];
    const r = run({ events, inBatch });
    expect(r.cards).toHaveLength(K.ONBOARDING_CARDS - 3); // 10 - 3 answers that count = 7
    for (const b of inBatch) expect(ids(r)).not.toContain(b.version_id);
  });

  it("after 3 No impressions the batch still holds ONBOARDING_CARDS more cards, none of them already shown", () => {
    const inBatch = STACK_NONHOME.slice(0, 3).map((d) => ({ version_id: d.version_id, answer: "no_impression" as const }));
    const r = run({ events, inBatch });
    expect(r.cards).toHaveLength(K.ONBOARDING_CARDS);
    for (const b of inBatch) expect(ids(r)).not.toContain(b.version_id);
  });
});
