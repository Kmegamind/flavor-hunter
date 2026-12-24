// Issue #243: the swipe card stack. Spec (after the 2026-12-24 spec-gap sweep and its follow-up):
// docs/features/12-taste-model.md AC-12-10 (steps 0-7), AC-12-11 (compositions), AC-12-12 (the same filters as
// Today), AC-12-23 (family), AC-12-24 (version shown), AC-12-25 (answered = any version of the concept), AC-12-26
// (staples); docs/features/03-swipe.md AC-03-02, AC-03-03, AC-03-04, AC-03-30, AC-03-32. Safety: card-stack-safety.
//
// Public interface these tests expect (new module ./card-stack; the old ./batch is not touched, wiring is #266):
//   buildBatch(input: BuildBatchInput): { cards: readonly { version_id: string; slot: string }[]; outOfCards: boolean }
//   BuildBatchInput = {
//     kind: "onboarding" | "batch"; seed: string; now: string (ISO);
//     homes: readonly string[];                       // the user's home countries, in order (AC-12-01)
//     events: readonly { at: string; event: TasteEvent }[];  // stored events, oldest first; the profile is their
//                                                     // replay (AC-12-08, #242 wiring note 3)
//     catalog: ReadonlyMap<string, row>;              // the full catalog, not only the pool (#242 wiring note 2)
//     isEligible: (row) => boolean;                   // the shared eligibility function (07)
//     inBatch?: readonly { version_id: string; answer: Answer }[];  // this batch so far (pending, not applied)
//   }
//   `cards` is the rest of the batch after inBatch. `slot` is "easy_yes" | "coverage" | "twin" | "ceiling" |
//   "crave_check" | "surprise" (03 `stack_slot`; "crave_check" is a coordinator default, the name is not in 03 yet);
//   staple-mode cards (step 7) are not slot-checked.
//
// Users have home CN unless a test says otherwise; synthetic fixture only (tests/taste/fixtures.ts); arithmetic in
// .agent-handoff/243/tests.md.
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

const HOMES: readonly string[] = ["CN"];
const NOW = "2026-12-24T12:00:00.000Z";
const DAY_MS = 86_400_000;
const T0 = Date.parse("2026-01-01T12:00:00.000Z");
const day = (n: number): string => new Date(T0 + n * DAY_MS).toISOString();
const SEEDS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];

type Dated = { readonly at: string; readonly event: TasteEvent };
type InBatch = { readonly version_id: string; readonly answer: Answer };

const asRow = (d: unknown): SyntheticDish => d as SyntheticDish;
const NO_RULES = (d: unknown): boolean => eligible(toEligibilityDish(asRow(d)), makeRules()).ok;

interface Opts {
  kind?: "onboarding" | "batch";
  seed?: string;
  now?: string;
  homes?: readonly string[];
  events?: readonly Dated[];
  dishes?: readonly SyntheticDish[];
  inBatch?: readonly InBatch[];
}

function run(o: Opts = {}) {
  return buildBatch({
    kind: o.kind ?? "onboarding",
    seed: o.seed ?? "seed",
    now: o.now ?? NOW,
    homes: o.homes ?? HOMES,
    events: o.events ?? [],
    catalog: catalogOf(o.dishes ?? STACK_DISHES),
    isEligible: NO_RULES,
    inBatch: o.inBatch ?? [],
  });
}

type Result = ReturnType<typeof run>;
const ids = (r: Result): string[] => r.cards.map((c) => c.version_id);
const countSlots = (r: Result, slot: string): number => r.cards.filter((c) => c.slot === slot).length;

function profileOf(events: readonly Dated[], catalog: SyntheticCatalog, homes: readonly string[] = HOMES): TasteProfile {
  return replay(createProfile({ home_countries: homes }), events.map((e) => e.event), catalog);
}

const at = (n: number, event: TasteEvent): Dated => ({ at: day(n), event });
const fav = (d: SyntheticDish, n = -100): Dated => at(n, { kind: "favourite", version_id: d.version_id });
const ans = (d: SyntheticDish, answer: Answer, n = -100): Dated => at(n, { kind: "answer", version_id: d.version_id, answer });
const pile = (ds: readonly SyntheticDish[], answer: Answer): InBatch[] => ds.map((d) => ({ version_id: d.version_id, answer }));

function expectNoAdjacentFamilyOrCountry(cardIds: readonly string[], catalog: SyntheticCatalog): void {
  for (let i = 1; i < cardIds.length; i += 1) {
    const a = catalog.get(cardIds[i - 1]) as SyntheticDish;
    const b = catalog.get(cardIds[i]) as SyntheticDish;
    expect(a.country, `country at positions ${i - 1} and ${i}`).not.toBe(b.country);
    expect(a.family, `family at positions ${i - 1} and ${i}`).not.toBe(b.family);
  }
}

/** A plain non-home row: its own country, family and pattern, pop_global 0.90 (P 0.63) unless given. */
function plain(id: string, country: string, extra: Partial<Parameters<typeof dish>[0]> = {}): SyntheticDish {
  return dish({
    id: `${id}/common`, // dish id `<concept>/<variant>` (AC-11-44)
    country,
    family: `${id}_fam`,
    pattern: `${id}_pat`,
    carrier: "broth",
    main: "beef",
    aroma: [`${id}_a`, `${id}_b`],
    format: "bowl_soup",
    pop_global: 0.9,
    ...extra,
  });
}

// ---------------------------------------------------------------------------------------------------------------

describe("batch length and output (AC-03-30, AC-03-04, AC-12-11)", () => {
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

describe("step 0 filters (AC-12-10, AC-12-12, AC-12-24, AC-12-25)", () => {
  it("never shows a non-meal, locked gated, locked bitter-led, below-gate or non-common-version row, nor an answered dish", () => {
    for (const seed of SEEDS) {
      const shown = new Set(ids(run({ seed, events: [fav(STACK_FAV)] })));
      for (const d of STACK_NEVER) expect(shown.has(d.version_id), `${d.version_id} (seed ${seed})`).toBe(false);
      expect(shown.has(STACK_FAV.version_id)).toBe(false);
    }
  });

  it("meal-eligible only: a non-meal dish is left out even when the pool is short", () => {
    const r = run({ dishes: [STACK_NOT_MEAL, STACK_NONHOME[0], STACK_NONHOME[1]] });
    expect(ids(r).sort()).toEqual([STACK_NONHOME[0].version_id, STACK_NONHOME[1].version_id].sort());
  });

  it("one per concept, the global is_common_version when no version_choice is stored (AC-12-24)", () => {
    const r = run({ dishes: [STACK_VERSION_COMMON, STACK_VERSION_OTHER, STACK_NONHOME[0]] });
    expect(ids(r)).toContain(STACK_VERSION_COMMON.version_id);
    expect(ids(r)).not.toContain(STACK_VERSION_OTHER.version_id);
  });

  it("after Not the version I know, the concept is re-asked with the chosen version only (AC-12-05, AC-12-24)", () => {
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

  it("an answer on any version answers the concept: Would order on the non-common version hides the common one (AC-12-25)", () => {
    const pool = [STACK_VERSION_COMMON, STACK_VERSION_OTHER, STACK_NONHOME[0]];
    const r = run({ kind: "batch", dishes: pool, events: [ans(STACK_VERSION_OTHER, "would_order")] });
    expect(ids(r)).toEqual([STACK_NONHOME[0].version_id]);
  });

  it("a No impression is not an answer: the dish is only in cooldown, not answered (AC-12-25)", () => {
    const pool = [STACK_NONHOME[0], STACK_NONHOME[1]];
    // 0.63 x 0.5 = 0.315: below P_GATE_BATCH but >= SURPRISE_P_MIN, so after the cooldown it can come back as the surprise.
    const r = run({ kind: "batch", dishes: pool, now: day(70), events: [ans(STACK_NONHOME[0], "no_impression", 0)] });
    expect(ids(r).sort()).toEqual(pool.map((d) => d.version_id).sort());
  });

  describe("the same filters as Today: ceilings and avoided ingredients (AC-12-12)", () => {
    // A Too spicy chip on SPICY (chili_heat 0.50), no anchor above it: heat ceiling 0.50 - 0.05 = 0.45.
    const SPICY = plain("spicy", "SN", { dims: { chili_heat: 0.5 } });
    const HOTTER = plain("hotter", "GH", { dims: { chili_heat: 0.6 } });
    const MILDER = plain("milder", "KE", { dims: { chili_heat: 0.4 } });
    const pool = [SPICY, HOTTER, MILDER, STACK_NONHOME[0]];

    it("a card above a learned ceiling never shows", () => {
      const events = [
        at(-5, { kind: "answer", version_id: SPICY.version_id, answer: "wouldnt_order", chips: [{ kind: "too_much", dim: "chili_heat" }] }),
      ];
      const shown = ids(run({ kind: "batch", dishes: pool, events }));
      expect(shown).not.toContain(HOTTER.version_id);
      expect(shown).toContain(MILDER.version_id);
    });

    it("control: without the chip, the hotter dish shows (short pool)", () => {
      expect(ids(run({ kind: "batch", dishes: pool, events: [ans(SPICY, "wouldnt_order", -5)] }))).toContain(HOTTER.version_id);
    });

    it("a card with a required avoided ingredient never shows; an optional one is kept", () => {
      const ing = (opt: boolean) => [
        { name: "beef", optional: false },
        { name: "coriander", optional: opt },
      ];
      const SOURCE = plain("cori_src", "SN", { ingredients: ing(false) });
      const REQUIRED = plain("cori_req", "GH", { ingredients: ing(false) });
      const OPTIONAL = plain("cori_opt", "KE", { ingredients: ing(true) });
      const events = [
        at(-5, {
          kind: "answer",
          version_id: SOURCE.version_id,
          answer: "wouldnt_order",
          chips: [{ kind: "avoid_ingredient", ingredient: "coriander" }],
        }),
      ];
      const shown = ids(run({ kind: "batch", dishes: [SOURCE, REQUIRED, OPTIONAL, STACK_NONHOME[0]], events }));
      expect(shown).not.toContain(REQUIRED.version_id);
      expect(shown).toContain(OPTIONAL.version_id);
    });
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

  describe("No impression cooldown and re-ask limit (AC-03-32, AC-03-02)", () => {
    // D: CN tofu, 0.9 x pop_home_CN 0.90 = 0.81 before adjustment. B0..B5: other CN tofu rows, answered Crave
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
    const cooked = (n: number): Dated => at(n, { kind: "cooked", version_id: D.version_id });
    const boosts = BOOSTS.map((b, i) => ans(b, "crave", -30 + i));
    const shownAt = (now: string, events: readonly Dated[]) => ids(run({ kind: "batch", dishes: pool, now, events }));
    const pD = (events: readonly Dated[]) => pEaten(D, profileOf(events, catalog));

    it("is hidden on day 59 after a No impression (P 0.81 x 0.5 = 0.405 still passes the gate)", () => {
      const events = [ni(0)];
      expect(pD(events)).toBeCloseTo(0.405, 9);
      expect(pD(events)).toBeGreaterThanOrEqual(K.P_GATE_BATCH);
      const shown = shownAt(day(59), events);
      expect(shown).not.toContain(D.version_id);
      expect(shown).toContain(STACK_NONHOME[0].version_id);
    });

    it("returns on the day its cooldown ends (day NO_IMPRESSION_COOLDOWN_DAYS = 60)", () => {
      expect(shownAt(day(K.NO_IMPRESSION_COOLDOWN_DAYS), [ni(0)])).toContain(D.version_id);
    });

    it("returns early after an eaten sign (cooked): 0.405 x 1.3 = 0.5265", () => {
      const events = [ni(0), cooked(10)];
      expect(pD(events)).toBeCloseTo(0.5265, 9);
      expect(shownAt(day(20), events)).toContain(D.version_id);
    });

    it("Want to eat (saved) is not an eaten sign: still hidden on day 20 (P stays 0.405)", () => {
      const events = [ni(0), at(10, { kind: "saved", version_id: D.version_id })];
      expect(pD(events)).toBeCloseTo(0.405, 9);
      expect(shownAt(day(20), events)).not.toContain(D.version_id);
    });

    it("can be re-asked a second time (2 No impressions, 60 days after the last): P capped at 0.95", () => {
      const events = [...boosts, ni(0), ni(60)];
      expect(pD(events)).toBeCloseTo(0.95, 9); // 0.81 x 1.3^6 x 0.5^2 = 0.977... -> P_CAP
      expect(shownAt(day(120), events)).toContain(D.version_id);
    });

    it("is never re-asked after NO_IMPRESSION_MAX_REASKS re-asks (3 No impressions), even a year later", () => {
      const events = [...boosts, ni(0), ni(60), ni(120)];
      expect(pD(events)).toBeCloseTo(0.48871441125, 9); // 0.81 x 4.826809 x 0.125
      expect(pD(events)).toBeGreaterThanOrEqual(K.P_GATE_BATCH);
      const shown = shownAt(day(500), events);
      expect(shown).not.toContain(D.version_id);
      expect(shown).toContain(STACK_NONHOME[0].version_id);
    });

    it("the re-ask limit also caps returns after an eaten sign (3 No impressions, then cooked)", () => {
      const events = [...boosts, ni(0), ni(60), ni(120), cooked(130)];
      expect(pD(events)).toBeCloseTo(0.635328734625, 9); // 0.48871441125 x 1.3
      expect(shownAt(day(140), events)).not.toContain(D.version_id);
    });
  });
});

describe("step 1 familiarity gate and the surprise floor (AC-12-10, AC-12-11)", () => {
  it("onboarding: every card has P(eaten) >= P_GATE_ONBOARDING", () => {
    const catalog = catalogOf(STACK_DISHES);
    const events = [fav(STACK_FAV)];
    const p = profileOf(events, catalog);
    for (const seed of SEEDS) {
      for (const c of run({ seed, events }).cards) {
        const d = catalog.get(c.version_id) as SyntheticDish;
        expect(pEaten(d, p), `${c.version_id} (seed ${seed})`).toBeGreaterThanOrEqual(K.P_GATE_ONBOARDING);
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

  const LOW = plain("low", "AU", { pop_global: 0.5 }); // 0.7 x 0.50 = 0.35: under P_GATE_BATCH, over SURPRISE_P_MIN
  const TINY = plain("tiny", "CA", { pop_global: 0.1 }); // 0.7 x 0.10 = 0.07 < SURPRISE_P_MIN 0.1

  it("later batches: only the surprise card may be under P_GATE_BATCH, never under SURPRISE_P_MIN; one surprise", () => {
    const dishes = [...STACK_DISHES, LOW, TINY];
    const catalog = catalogOf(dishes);
    const events = [fav(STACK_FAV)];
    const p = profileOf(events, catalog);
    for (const seed of SEEDS) {
      const r = run({ kind: "batch", seed, dishes, events });
      expect(countSlots(r, "surprise"), `seed ${seed}`).toBe(1);
      for (const c of r.cards) {
        const v = pEaten(catalog.get(c.version_id) as SyntheticDish, p);
        expect(v, `${c.version_id} (seed ${seed})`).toBeGreaterThanOrEqual(K.SURPRISE_P_MIN);
        if (v < K.P_GATE_BATCH) expect(c.slot, `${c.version_id} (seed ${seed})`).toBe("surprise");
      }
    }
  });

  it("short later-batch pool: a dish between SURPRISE_P_MIN and the gate shows as the surprise; one under SURPRISE_P_MIN never", () => {
    for (const seed of SEEDS) {
      const r = run({ kind: "batch", seed, dishes: [LOW, TINY, STACK_NONHOME[0], STACK_NONHOME[1]] });
      expect(r.cards.find((c) => c.version_id === LOW.version_id)?.slot, `seed ${seed}`).toBe("surprise");
      expect(ids(r)).not.toContain(TINY.version_id);
    }
  });

  it("onboarding has no surprise card", () => {
    for (const seed of SEEDS) expect(countSlots(run({ seed, events: [fav(STACK_FAV)] }), "surprise")).toBe(0);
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

  it("Wouldn't order, No impression and Want to eat (saved) do not count toward the unlock", () => {
    const s = shown([
      ans(answered[0], "crave"),
      ans(answered[1], "would_order"),
      ans(answered[2], "wouldnt_order"),
      ans(answered[3], "no_impression"),
      at(-90, { kind: "saved", version_id: PLAIN.version_id }),
    ]);
    expect(s).not.toContain(STACK_GATED.version_id);
    expect(s).not.toContain(STACK_BITTER.version_id);
  });

  it("open with 3 loved answers", () => {
    const s = shown([ans(answered[0], "crave"), ans(answered[1], "would_order"), ans(answered[2], "would_order")]);
    expect(s).toContain(STACK_GATED.version_id);
    expect(s).toContain(STACK_BITTER.version_id);
  });

  it("an onboarding favourite counts (as Crave): 2 favourites + 1 Would order open", () => {
    const s = shown([fav(answered[0]), fav(answered[1]), ans(answered[2], "would_order")]);
    expect(s).toContain(STACK_GATED.version_id);
    expect(s).toContain(STACK_BITTER.version_id);
  });
});

describe("onboarding composition (AC-12-11) and order (AC-12-10 steps 5-6, AC-12-26)", () => {
  const catalog = catalogOf(STACK_DISHES);
  const events = [fav(STACK_FAV)];

  it("1 easy yes first, a home staple (home country, P >= STAPLE_P); 6 coverage, 2 twins, 1 ceiling", () => {
    const p = profileOf(events, catalog);
    for (const seed of SEEDS) {
      const r = run({ seed, events });
      expect(r.cards[0]?.slot, `seed ${seed}`).toBe("easy_yes");
      const first = catalog.get(r.cards[0].version_id) as SyntheticDish;
      expect(first.country).toBe("CN");
      expect(pEaten(first, p)).toBeGreaterThanOrEqual(K.STAPLE_P);
      expect(countSlots(r, "easy_yes")).toBe(1);
      expect(countSlots(r, "coverage")).toBe(6);
      expect(countSlots(r, "twin")).toBe(2);
      expect(countSlots(r, "ceiling")).toBe(1);
    }
  });

  it("a user with no home: the easy yes is a staple of any country (P >= STAPLE_P)", () => {
    const p = profileOf(events, catalog, []);
    for (const seed of SEEDS) {
      const r = run({ seed, events, homes: [] });
      expect(r.cards[0]?.slot, `seed ${seed}`).toBe("easy_yes");
      expect(pEaten(catalog.get(r.cards[0].version_id) as SyntheticDish, p)).toBeGreaterThanOrEqual(K.STAPLE_P);
    }
  });

  it("twin cards differ from the favourite in exactly one layer-3 slot (step 3)", () => {
    const twinIds = new Set(STACK_FAV_TWINS.map((d) => d.version_id));
    for (const seed of SEEDS) {
      const twins = run({ seed, events }).cards.filter((c) => c.slot === "twin");
      for (const c of twins) {
        expect(twinIds.has(c.version_id), `${c.version_id} (seed ${seed})`).toBe(true);
        expect(slotDifferences(catalog.get(c.version_id) as SyntheticDish, STACK_FAV)).toBe(1);
      }
    }
  });

  it("never two of the same family (AC-12-23) or country in a row", () => {
    for (const seed of SEEDS) expectNoAdjacentFamilyOrCountry(ids(run({ seed, events })), catalog);
  });

  it("at most HOME_CARD_MAX cards from all homes together, at least NONHOME_COVERAGE_MIN coverage cards from no home", () => {
    const JP_HOME = Array.from({ length: 6 }, (_, i) => plain(`jph${i}`, "JP", { pop_global: 0.95 })); // 0.9 x 0.95 = 0.855
    const homes = ["CN", "JP"];
    const dishes = [...STACK_HOME, ...JP_HOME, ...STACK_NONHOME.slice(1, 4), STACK_FAV, ...STACK_FAV_TWINS];
    const cat = catalogOf(dishes);
    const isHome = (id: string) => homes.includes((cat.get(id) as SyntheticDish).country);
    for (const seed of SEEDS) {
      const r = run({ seed, dishes, homes, events });
      expect(r.cards.filter((c) => isHome(c.version_id)).length, `seed ${seed}`).toBeLessThanOrEqual(K.HOME_CARD_MAX);
      const nonHomeCoverage = r.cards.filter((c) => c.slot === "coverage" && !isHome(c.version_id));
      expect(nonHomeCoverage.length, `seed ${seed}`).toBeGreaterThanOrEqual(K.NONHOME_COVERAGE_MIN);
    }
  });
});

describe("step 4 ceiling ladder (AC-12-10)", () => {
  // Answered: favourites STACK_FAV and its format twin (both chili_heat 0.20). They also cover every coverage value of
  // the ladder rows (pattern, carrier, main, sources), so coverage never takes them. Ladder rows differ from both
  // favourites in 2 slots (format, texture), so they are not twins. Heat is the first dim and is unchecked.
  const [T1] = STACK_FAV_TWINS;
  const ladder = (id: string, heat: number) =>
    dish({
      id,
      country: "TH",
      family: "curry",
      pattern: STACK_FAV.pattern,
      carrier: STACK_FAV.carrier,
      main: STACK_FAV.main_ingredient,
      aroma: ["coconut", "lemongrass"],
      format: "handheld",
      crisp: "fried_coating",
      pop_global: 0.9,
      dims: { chili_heat: heat },
    });
  const L35 = ladder("ladder35/common", 0.35); // 0.20 + LADDER_STEP 0.15 = 0.35
  const L65 = ladder("ladder65/common", 0.65);
  const dishes = [...STACK_DISHES, L35, L65];
  const events = [fav(STACK_FAV, -20), fav(T1, -10)];

  it("the ceiling card is the heat dish one LADDER_STEP above the highest heat answered (0.20 + 0.15 = 0.35)", () => {
    for (const seed of SEEDS) {
      const r = run({ seed, dishes, events });
      const ceiling = r.cards.filter((c) => c.slot === "ceiling");
      expect(ceiling.map((c) => c.version_id), `seed ${seed}`).toEqual([L35.version_id]);
    }
  });

  it("never goes above a ceiling the user set: with heat ceiling 0.30 (Too spicy on a 0.35 dish) no ladder row shows", () => {
    const SPICY = plain("ladder_spicy", "SN", { dims: { chili_heat: 0.35 } });
    const withChip = [
      ...events,
      at(-5, { kind: "answer", version_id: SPICY.version_id, answer: "wouldnt_order", chips: [{ kind: "too_much", dim: "chili_heat" }] }),
    ];
    for (const seed of SEEDS) {
      const shown = ids(run({ seed, dishes: [...dishes, SPICY], events: withChip }));
      expect(shown).not.toContain(L35.version_id);
      expect(shown).not.toContain(L65.version_id);
    }
  });
});

describe("later-batch composition (AC-12-11)", () => {
  const catalog = catalogOf(STACK_DISHES);
  // Latest Crave or Wouldn't order: STACK_NO (Wouldn't order, after the favourite and a Crave).
  const events = [fav(STACK_FAV, -30), ans(STACK_NONHOME[0], "crave", -20), ans(STACK_NO, "wouldnt_order", -10)];
  const craveAnchors = [STACK_FAV, STACK_NONHOME[0]];

  it("2 coverage, 1 twin, 1 ceiling or crave check, 1 surprise: 5 cards", () => {
    for (const seed of SEEDS) {
      const r = run({ kind: "batch", seed, events });
      expect(r.cards, `seed ${seed}`).toHaveLength(K.SWIPE_BATCH_SIZE);
      expect(countSlots(r, "coverage")).toBe(2);
      expect(countSlots(r, "twin")).toBe(1);
      expect(countSlots(r, "ceiling") + countSlots(r, "crave_check")).toBe(1);
      expect(countSlots(r, "surprise")).toBe(1);
    }
  });

  it("a crave check is a twin (one slot) of a Crave anchor", () => {
    for (const seed of SEEDS) {
      for (const c of run({ kind: "batch", seed, events }).cards.filter((x) => x.slot === "crave_check")) {
        const d = catalog.get(c.version_id) as SyntheticDish;
        expect(craveAnchors.some((a) => slotDifferences(d, a) === 1), `${c.version_id} (seed ${seed})`).toBe(true);
      }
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

  it("a No impression counts as one of the 5 cards: after [No impression, Would order], 3 cards remain", () => {
    const inBatch = [...pile([STACK_NONHOME[5]], "no_impression"), ...pile([STACK_NONHOME[6]], "would_order")];
    const r = run({ kind: "batch", events, inBatch });
    expect(r.cards).toHaveLength(K.SWIPE_BATCH_SIZE - 2);
    for (const b of inBatch) expect(ids(r)).not.toContain(b.version_id);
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

describe("No impression inside a batch (AC-12-10 step 7, AC-12-11, AC-12-26, AC-03-32)", () => {
  const catalog = catalogOf(STACK_DISHES);
  const events = [fav(STACK_FAV)];
  const p = profileOf(events, catalog);
  const isStaple = (id: string) => {
    const d = catalog.get(id) as SyntheticDish;
    return d.country === "CN" && pEaten(d, p) >= K.STAPLE_P;
  };
  const streak = pile(STACK_NONHOME.slice(0, K.NOIMP_STREAK), "no_impression");

  it("after NOIMP_STREAK No impressions in a row, the next cards are home staples while staples last (8 in the pool)", () => {
    for (const seed of SEEDS) {
      const r = run({ seed, events, inBatch: streak });
      const firstEight = ids(r).slice(0, 8);
      expect(firstEight, `seed ${seed}`).toHaveLength(8);
      for (const id of firstEight) expect(isStaple(id), `${id} (seed ${seed})`).toBe(true);
    }
  });

  it("a Wouldn't order does not end staple mode", () => {
    const inBatch = [...streak, ...pile([STACK_NONHOME[3]], "wouldnt_order")];
    for (const seed of SEEDS) expect(isStaple(ids(run({ seed, events, inBatch }))[0]), `seed ${seed}`).toBe(true);
  });

  it("a Would order ends staple mode: the order rule (no same country or family in a row) is back", () => {
    const inBatch = [...streak, ...pile([STACK_NONHOME[3]], "would_order")];
    for (const seed of SEEDS) expectNoAdjacentFamilyOrCountry(ids(run({ seed, events, inBatch })), catalog);
  });

  it("onboarding: a No impression draws a replacement: [Would order, NI, Crave, Wouldn't order] leaves 10 - 3 = 7", () => {
    const inBatch: InBatch[] = [
      { version_id: STACK_NONHOME[0].version_id, answer: "would_order" },
      { version_id: STACK_NONHOME[1].version_id, answer: "no_impression" },
      { version_id: STACK_NONHOME[2].version_id, answer: "crave" },
      { version_id: STACK_NONHOME[3].version_id, answer: "wouldnt_order" },
    ];
    const r = run({ events, inBatch });
    expect(r.cards).toHaveLength(7);
    for (const b of inBatch) expect(ids(r)).not.toContain(b.version_id);
  });

  it("onboarding: after 3 No impressions, 10 more cards (13 shown at most)", () => {
    const r = run({ events, inBatch: streak });
    expect(r.cards).toHaveLength(K.ONBOARDING_CARDS);
    for (const b of streak) expect(ids(r)).not.toContain(b.version_id);
  });

  it("onboarding: at most ONBOARDING_REPLACEMENTS_MAX replacements: after 4 No impressions, 13 - 4 = 9 cards remain", () => {
    const four = pile(STACK_NONHOME.slice(0, 4), "no_impression");
    const r = run({ events, inBatch: four });
    expect(r.cards).toHaveLength(K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX - four.length);
  });
});
