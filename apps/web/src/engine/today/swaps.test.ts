// Swap options on Today cards (#45). Spec: docs/features/02-today.md AC-02-20, AC-02-22; safety AC-07-17, AC-07-23.
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { loadSeedCatalog, makeDish, makeRules, randomRuleSet, seededRandom } from "../eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { buildProfile } from "../profile/profile";
import { baseInput, flavour } from "../profile/test-fixtures";
import type { Dish, FlavourDimension } from "../types";
import { rankToday, type Hunger, type Segment, type TodayHome, type TodayPick, type TodayResult } from "./rank-today";
import { SWAP_CONSTANTS, SWAP_LABELS, swapChips, swapOptions, type SwapContext, type SwapKind } from "./swaps";
import type { TasteHistory } from "./tags";
import { TASTE_CONSTANTS } from "../config/taste-constants";
import { cookTimeLimit } from "./slots";

const config = DEFAULT_ENGINE_CONFIG;
const profile = buildProfile(baseInput(), config);
const D = SWAP_CONSTANTS.minFlavourDelta;

function dish(id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  return makeDish({
    dishId: `${id}/ref`,
    conceptId: id,
    canonicalName: id,
    region: "North America",
    countryCode: "US",
    flavour: flavour(),
    dietary: { vegetarian: "not_compatible", vegan: "not_compatible" },
    ...extra,
  });
}

const pickOf = (d: Dish, segment: Segment, isHomePick = false): TodayPick => ({ dish: d, segment, isHomePick, notes: [] });

/** A board with the card under test at cook[0], plus filler picks that are not home dishes. */
function board(card: TodayPick, others: { cook?: TodayPick[]; eat?: TodayPick[] } = {}): TodayResult {
  const cook = [card.segment === "cook" ? card : null, ...(others.cook ?? [])].filter((p): p is TodayPick => p !== null);
  const eat = [card.segment === "eat" ? card : null, ...(others.eat ?? [])].filter((p): p is TodayPick => p !== null);
  const all = [...cook, ...eat];
  const home = all.find((p) => p.isHomePick);
  const homeSlot = home
    ? { segment: home.segment, index: (home.segment === "cook" ? cook : eat).indexOf(home) }
    : null;
  return {
    cook,
    eat,
    homeSlot,
    home: { status: home ? "guaranteed" : "no_home", note: null },
    complete: false,
    nEligible: all.length,
    engineVersion: config.version,
  };
}

function ctx(today: TodayResult, catalog: Dish[], overrides: Partial<SwapContext> = {}): SwapContext {
  const history: TasteHistory = { homes: [], eaten: [], loved: [], liked: [] };
  return {
    catalog: [...today.cook, ...today.eat].map((p) => p.dish).concat(catalog),
    rules: makeRules(),
    profile,
    hunger: "hungry",
    config,
    today,
    history,
    ...overrides,
  };
}

const at = (segment: Segment, index = 0) => ({ segment, index });
const kinds = (opts: readonly { kind: SwapKind }[]) => opts.map((o) => o.kind);

describe("swapOptions: flavour swaps need a clearly different, eligible dish (AC-02-20)", () => {
  const cases: [SwapKind, FlavourDimension, number][] = [
    ["spicier", "chili_heat", +1],
    ["milder", "chili_heat", -1],
    ["lighter", "richness", -1],
    ["heartier", "richness", +1],
  ];

  it.each(cases)("%s: offers a dish clearly further along %s", (kind, dim, sign) => {
    const card = pickOf(dish("CARD"), "cook");
    const alt = dish("ALT", { flavour: flavour({ [dim]: 0.5 + sign * (D + 0.1) }) });
    const opt = swapOptions(at("cook"), kind, ctx(board(card), [alt]));
    expect(opt?.dish.dishId).toBe("ALT/ref");
    expect(opt?.kind).toBe(kind);
  });

  it.each(cases)("%s: hidden when only a near-duplicate exists along %s", (kind, dim, sign) => {
    const card = pickOf(dish("CARD"), "cook");
    const near = dish("NEAR", { flavour: flavour({ [dim]: 0.5 + sign * (D - 0.05) }) });
    expect(swapOptions(at("cook"), kind, ctx(board(card), [near]))).toBeNull();
  });

  it.each(cases)("%s: hidden when the only alternative breaks a rule or is unknown [safety]", (kind, dim, sign) => {
    const card = pickOf(dish("CARD"), "cook");
    const f = flavour({ [dim]: 0.5 + sign * (D + 0.1) });
    const bad = dish("BAD", { flavour: f, dietary: { peanut_free: "not_compatible" } });
    const unk = dish("UNK", { flavour: f, dietary: { peanut_free: "unknown" } });
    const custom = dish("CUSTOM", { flavour: f, source: "llm_lookup" });
    const opts = ctx(board(card), [bad, unk, custom], { rules: makeRules(["peanut_free"]) });
    expect(swapOptions(at("cook"), kind, opts)).toBeNull();
  });

  it("never offers the same concept or a dish already on the board", () => {
    const card = pickOf(dish("CARD"), "cook");
    const variant = makeDish({ dishId: "CARD/hot", conceptId: "CARD", flavour: flavour({ chili_heat: 0.9 }) });
    const onBoard = pickOf(dish("SHOWN", { flavour: flavour({ chili_heat: 0.9 }) }), "eat");
    const today = board(card, { eat: [onBoard] });
    expect(swapOptions(at("cook"), "spicier", ctx(today, [variant]))).toBeNull();
  });

  it("respects the heat ceiling: no Spicier when hotter dishes exceed it [safety]", () => {
    const card = pickOf(dish("CARD", { flavour: flavour({ chili_heat: 0.2 }) }), "cook");
    const hot = dish("HOT", { flavour: flavour({ chili_heat: 1 }) });
    const rules = { ...makeRules(), heat: "not_spicy" as const };
    for (const d of [hot]) expect(eligible(d, rules).ok).toBe(false);
    expect(swapOptions(at("cook"), "spicier", ctx(board(card), [hot], { rules }))).toBeNull();
  });

  it("keeps the meal-role rule: mains only unless Peckish", () => {
    const card = pickOf(dish("CARD"), "cook");
    const snack = dish("SNACK", { mealRole: "snack", flavour: flavour({ chili_heat: 0.9 }) });
    const dessert = dish("SWEET", { mealRole: "dessert", flavour: flavour({ chili_heat: 0.9 }) });
    expect(swapOptions(at("cook"), "spicier", ctx(board(card), [snack, dessert]))).toBeNull();
    const peckish = swapOptions(at("cook"), "spicier", ctx(board(card), [snack, dessert], { hunger: "peckish" }));
    expect(peckish?.dish.dishId).toBe("SNACK/ref");
  });

  it("picks the best-fitting alternative, deterministically", () => {
    const card = pickOf(dish("CARD"), "cook");
    const alts = Array.from({ length: 8 }, (_, i) => dish(`ALT-${i}`, { flavour: flavour({ chili_heat: 0.7 + i * 0.03 }) }));
    const a = swapOptions(at("cook"), "spicier", ctx(board(card), alts));
    const b = swapOptions(at("cook"), "spicier", ctx(board(card), [...alts].reverse()));
    expect(a?.dish.dishId).toBeDefined();
    expect(a?.dish.dishId).toBe(b?.dish.dishId);
  });
});

describe("swapOptions: Quicker (Cook only, needs practicality data)", () => {
  const quick = dish("QUICK", { makeTimeMin: 15 });

  it("offers a dish at least the minimum gap quicker on a Cook at home card", () => {
    const card = pickOf(dish("CARD", { makeTimeMin: 40 }), "cook");
    expect(swapOptions(at("cook"), "quicker", ctx(board(card), [quick]))?.dish.dishId).toBe("QUICK/ref");
  });

  it("hidden on Eat out cards", () => {
    const card = pickOf(dish("CARD", { makeTimeMin: 40 }), "eat");
    expect(swapOptions(at("eat"), "quicker", ctx(board(card), [quick]))).toBeNull();
  });

  it("hidden when the card or the alternative has no make time", () => {
    const unknownCard = pickOf(dish("CARD"), "cook");
    expect(swapOptions(at("cook"), "quicker", ctx(board(unknownCard), [quick]))).toBeNull();
    const card = pickOf(dish("CARD", { makeTimeMin: 40 }), "cook");
    expect(swapOptions(at("cook"), "quicker", ctx(board(card), [dish("NOTIME")]))).toBeNull();
  });

  it("hidden when the alternative is only a little quicker", () => {
    const card = pickOf(dish("CARD", { makeTimeMin: 40 }), "cook");
    const almost = dish("ALMOST", { makeTimeMin: 40 - SWAP_CONSTANTS.minQuickerMin + 1 });
    expect(swapOptions(at("cook"), "quicker", ctx(board(card), [almost]))).toBeNull();
  });
});

describe("swapOptions: Veggie", () => {
  const veg = dish("VEG", { dietary: { vegetarian: "compatible", vegan: "not_compatible" } });

  it("offers a vegetarian dish for a dish that is not vegetarian", () => {
    const card = pickOf(dish("CARD"), "cook");
    expect(swapOptions(at("cook"), "veggie", ctx(board(card), [veg]))?.dish.dishId).toBe("VEG/ref");
  });

  it("hidden when the dish is already vegetarian", () => {
    const card = pickOf(dish("CARD", { dietary: { vegetarian: "compatible" } }), "cook");
    expect(swapOptions(at("cook"), "veggie", ctx(board(card), [veg]))).toBeNull();
  });

  it("only offers dishes that are vegetarian as served (not ask-without, not unknown) [safety]", () => {
    const card = pickOf(dish("CARD"), "cook");
    const omit = dish("OMIT", { dietary: { vegetarian: "omit_on_request" } });
    const unk = dish("UNK", { dietary: { vegetarian: "unknown" } });
    expect(swapOptions(at("cook"), "veggie", ctx(board(card), [omit, unk]))).toBeNull();
  });

  it("hidden for a user who follows Vegetarian or Vegan (every dish shown already is)", () => {
    const card = pickOf(dish("CARD", { dietary: { vegetarian: "omit_on_request" } }), "cook");
    const rules = makeRules(["vegetarian"]);
    expect(swapOptions(at("cook"), "veggie", ctx(board(card), [veg], { rules }))).toBeNull();
  });
});

describe("swapOptions: Something new", () => {
  it("offers only a dish from a region the user has not eaten, loved, liked or set as home", () => {
    const card = pickOf(dish("CARD"), "cook");
    const seen = dish("SEEN", { region: "East Asia", countryCode: "JP" });
    const fresh = dish("FRESH", { region: "West Africa", countryCode: "NG" });
    const history: TasteHistory = { homes: [], eaten: [dish("SUSHI", { region: "East Asia" })], loved: [], liked: [] };
    expect(swapOptions(at("cook"), "something_new", ctx(board(card), [seen, fresh], { history }))?.dish.dishId).toBe(
      "FRESH/ref",
    );
    expect(swapOptions(at("cook"), "something_new", ctx(board(card), [seen], { history }))).toBeNull();
  });

  it("never offers a dish from the card's own region", () => {
    const card = pickOf(dish("CARD", { region: "West Africa" }), "cook");
    const same = dish("SAME", { region: "West Africa" });
    expect(swapOptions(at("cook"), "something_new", ctx(board(card), [same]))).toBeNull();
  });
});

describe("swapChips: up to 4 chips (AC-02-20)", () => {
  const rich = (id: string, f: Partial<Record<FlavourDimension, number>>, extra = {}) =>
    dish(id, { flavour: flavour(f), ...extra });
  const everything = [
    rich("HOT", { chili_heat: 0.9 }),
    rich("COOL", { chili_heat: 0.1 }),
    rich("LIGHT", { richness: 0.1 }),
    rich("HEAVY", { richness: 0.9 }),
    rich("QUICK", {}, { makeTimeMin: 10 }),
    rich("VEG", {}, { dietary: { vegetarian: "compatible" } }),
    rich("NEW", {}, { region: "West Africa" }),
  ];

  it("shows at most 4, in the PRD order, with one chip per opposite pair", () => {
    const card = pickOf(dish("CARD", { makeTimeMin: 40 }), "cook");
    const chips = swapChips(at("cook"), ctx(board(card), everything));
    expect(chips.length).toBeLessThanOrEqual(SWAP_CONSTANTS.maxChips);
    expect(chips.length).toBe(4);
    const k = kinds(chips);
    expect(k.includes("spicier") && k.includes("milder")).toBe(false);
    expect(k.includes("lighter") && k.includes("heartier")).toBe(false);
    const order = ["spicier", "milder", "lighter", "heartier", "quicker", "veggie", "something_new"];
    expect([...k].sort((a, b) => order.indexOf(a) - order.indexOf(b))).toEqual(k);
  });

  it("falls back to the other side of a pair when the preferred side has no dish", () => {
    const card = pickOf(dish("CARD", { flavour: flavour({ chili_heat: 0.2 }) }), "cook");
    const chips = swapChips(at("cook"), ctx(board(card), [rich("COOLER", { chili_heat: 0 })]));
    expect(kinds(chips)).toEqual(["milder"]);
  });

  it("shows no chip when no clearly different eligible dish exists", () => {
    const card = pickOf(dish("CARD"), "cook");
    expect(swapChips(at("cook"), ctx(board(card), [dish("TWIN")]))).toEqual([]);
  });

  it("every chip has a label", () => {
    expect(Object.keys(SWAP_LABELS).sort()).toEqual(
      ["heartier", "lighter", "milder", "quicker", "something_new", "spicier", "veggie"].sort(),
    );
    expect(SWAP_LABELS.something_new).toBe("Something new");
  });

  it("returns nothing for a card index that does not exist", () => {
    const card = pickOf(dish("CARD"), "cook");
    expect(swapChips(at("eat", 2), ctx(board(card), everything))).toEqual([]);
  });
});

describe("swaps and the Taste of home guarantee (AC-02-22)", () => {
  const homes: TodayHome[] = [{ countryCode: "JP", cuisineRegion: "East Asia" }];
  const history: TasteHistory = { homes, eaten: [], loved: [], liked: [] };
  const jp = (id: string, f: Partial<Record<FlavourDimension, number>> = {}) =>
    dish(id, { region: "East Asia", countryCode: "JP", flavour: flavour(f) });
  // Enough JP dishes that the region fallback stays off.
  const jpFill = [jp("JP-A", { chili_heat: 0.5 }), jp("JP-B", { chili_heat: 0.5 }), jp("JP-C", { chili_heat: 0.5 })];

  it("on the only home pick, offers only swaps that keep a home dish", () => {
    const card = pickOf(jp("CARD"), "cook", true);
    const today = board(card, { eat: [pickOf(dish("US-1"), "eat")] });
    const hotUs = dish("HOT-US", { flavour: flavour({ chili_heat: 0.95 }) });
    const hotJp = jp("HOT-JP", { chili_heat: 0.8 });
    const opt = swapOptions(at("cook"), "spicier", ctx(today, [hotUs, hotJp, ...jpFill], { history }));
    expect(opt?.dish.dishId).toBe("HOT-JP/ref");
    expect(opt?.isHomePick).toBe(true);
    expect(opt?.homeSlot).toEqual({ segment: "cook", index: 0 });
    expect(opt?.toast).toBeNull();
  });

  it("on the only home pick, hides a swap whose only alternatives are not home dishes", () => {
    const card = pickOf(jp("CARD"), "cook", true);
    const today = board(card);
    const opts = ctx(today, [dish("HOT-US", { flavour: flavour({ chili_heat: 0.95 }) }), ...jpFill], { history });
    expect(swapOptions(at("cook"), "spicier", opts)).toBeNull();
    expect(kinds(swapChips(at("cook"), opts))).not.toContain("spicier");
  });

  it("moves the guarantee to another home pick in the other segment, with the toast", () => {
    const card = pickOf(jp("CARD"), "cook", true);
    const otherHome = pickOf(jp("JP-EAT"), "eat", true);
    const today = { ...board(card, { eat: [pickOf(dish("US-1"), "eat"), otherHome] }), homeSlot: { segment: "cook" as const, index: 0 } };
    const hotUs = dish("HOT-US", { flavour: flavour({ chili_heat: 0.95 }) });
    const opt = swapOptions(at("cook"), "spicier", ctx(today, [hotUs, ...jpFill], { history }));
    expect(opt?.dish.dishId).toBe("HOT-US/ref");
    expect(opt?.isHomePick).toBe(false);
    expect(opt?.homeSlot).toEqual({ segment: "eat", index: 1 });
    expect(opt?.toast).toBe("Your taste of home pick is now in Eat out.");
  });

  it("keeps the guarantee in place, without a toast, when another home pick is in the same segment", () => {
    const card = pickOf(jp("CARD"), "eat", true);
    const today = {
      ...board(card, { eat: [pickOf(jp("JP-2"), "eat", true)] }),
      homeSlot: { segment: "eat" as const, index: 0 },
    };
    const opt = swapOptions(at("eat"), "spicier", ctx(today, [dish("HOT-US", { flavour: flavour({ chili_heat: 0.95 }) }), ...jpFill], { history }));
    expect(opt?.homeSlot).toEqual({ segment: "eat", index: 1 });
    expect(opt?.toast).toBeNull();
  });

  it("a swap on a card that is not the home pick leaves the guarantee alone", () => {
    const home = pickOf(jp("CARD-HOME"), "eat", true);
    const card = pickOf(dish("CARD"), "cook");
    const today = board(card, { eat: [home] });
    const opt = swapOptions(at("cook"), "spicier", ctx(today, [jp("HOT-JP", { chili_heat: 0.95 }), ...jpFill], { history }));
    expect(opt?.homeSlot).toEqual({ segment: "eat", index: 0 });
    expect(opt?.toast).toBeNull();
  });

  it("names Cook at home in the toast when the guarantee moves there", () => {
    const card = pickOf(jp("CARD"), "eat", true);
    const today = { ...board(card, { cook: [pickOf(jp("JP-COOK"), "cook", true)] }), homeSlot: { segment: "eat" as const, index: 0 } };
    const opt = swapOptions(at("eat"), "spicier", ctx(today, [dish("HOT-US", { flavour: flavour({ chili_heat: 0.95 }) }), ...jpFill], { history }));
    expect(opt?.toast).toBe("Your taste of home pick is now in Cook at home.");
  });
});

// Issue 286 round 3 (coordinator default 2026-12-26): on the taste-model path (`scores` given), a Cook at home swap
// keeps buildToday's time rule as a hard filter: a dish with no make time cannot be cooked (AC-12-17) and a dish over
// the hunger level's limit goes to Eat out (AC-02-06), so neither is ever a Cook at home swap. The user's own heat
// setting still binds (AC-07-17). Limits come from TASTE_CONSTANTS; the 10 and 90 minute values are checked against them.
describe("swapOptions on the taste-model path: Cook at home time rule and heat (issue 286, AC-12-17, AC-02-06)", () => {
  const K = TASTE_CONSTANTS;
  const PECKISH_LIMIT = K.COOK_TIME_LIMIT_PECKISH_MIN;
  const hotDish = (id: string, extra: Parameters<typeof makeDish>[0] = {}) =>
    dish(id, { flavour: flavour({ chili_heat: 0.9 }), ...extra });
  const cookCard = () => pickOf(dish("CARD", { flavour: flavour({ chili_heat: 0.2 }), makeTimeMin: 10 }), "cook");
  const eatCard = () => pickOf(dish("CARD", { flavour: flavour({ chili_heat: 0.2 }), makeTimeMin: 10 }), "eat");
  const scored = (entries: [Dish, number][]) => new Map(entries.map(([d, s]) => [d.dishId, s]));

  it("hand-checked limits: 10 min fits every hunger level, 90 min fits none", () => {
    expect(cookTimeLimit("peckish")).toBe(PECKISH_LIMIT);
    for (const limit of [K.COOK_TIME_LIMIT_PECKISH_MIN, K.COOK_TIME_LIMIT_HUNGRY_MIN, K.COOK_TIME_LIMIT_STARVING_MIN]) {
      expect(10).toBeLessThanOrEqual(limit);
      expect(90).toBeGreaterThan(limit);
    }
  });

  it("Peckish Cook card: a dish with no make time (higher score) is never the swap; the 10-min dish is", () => {
    const noTime = hotDish("A-NOTIME"); // makeTimeMin null
    const tenMin = hotDish("B-TEN", { makeTimeMin: 10 });
    const scores = scored([[noTime, 0.9], [tenMin, 0.5]]);
    const opt = swapOptions(at("cook"), "spicier", ctx(board(cookCard()), [noTime, tenMin], { hunger: "peckish", scores }));
    expect(opt?.dish.dishId).toBe("B-TEN/ref");
  });

  it("Peckish Cook card: when only a no-make-time dish is spicier, no Spicier chip", () => {
    const noTime = hotDish("A-NOTIME");
    const opts = ctx(board(cookCard()), [noTime], { hunger: "peckish", scores: scored([[noTime, 0.9]]) });
    expect(swapOptions(at("cook"), "spicier", opts)).toBeNull();
    expect(kinds(swapChips(at("cook"), opts))).not.toContain("spicier");
  });

  it("Peckish Cook card: when nothing fits the limit, no Spicier chip rather than a 90-min dish", () => {
    const ninety = hotDish("C-NINETY", { makeTimeMin: 90 });
    const opts = ctx(board(cookCard()), [ninety], { hunger: "peckish", scores: scored([[ninety, 0.9]]) });
    expect(swapOptions(at("cook"), "spicier", opts)).toBeNull();
    expect(kinds(swapChips(at("cook"), opts))).not.toContain("spicier");
  });

  it("control: the same 90-min dish and the no-make-time dish can be Eat out swaps", () => {
    const ninety = hotDish("C-NINETY", { makeTimeMin: 90 });
    const opts = ctx(board(eatCard()), [ninety], { hunger: "peckish", scores: scored([[ninety, 0.9]]) });
    expect(swapOptions(at("eat"), "spicier", opts)?.dish.dishId).toBe("C-NINETY/ref");
    const noTime = hotDish("A-NOTIME");
    const opts2 = ctx(board(eatCard()), [noTime], { hunger: "peckish", scores: scored([[noTime, 0.9]]) });
    expect(swapOptions(at("eat"), "spicier", opts2)?.dish.dishId).toBe("A-NOTIME/ref");
  });

  it("control: with an in-limit dish present, the 90-min dish (higher score) is not the Cook swap", () => {
    const ninety = hotDish("C-NINETY", { makeTimeMin: 90 });
    const tenMin = hotDish("B-TEN", { makeTimeMin: 10 });
    const scores = scored([[ninety, 0.9], [tenMin, 0.5]]);
    const opt = swapOptions(at("cook"), "spicier", ctx(board(cookCard()), [ninety, tenMin], { hunger: "peckish", scores }));
    expect(opt?.dish.dishId).toBe("B-TEN/ref");
  });

  it("[safety] heat not_spicy: no Spicier chip and no hot dish offered, even with the top score", () => {
    const rules = { ...makeRules(), heat: "not_spicy" as const };
    const card = pickOf(dish("CARD", { flavour: flavour({ chili_heat: 0 }), makeTimeMin: 10 }), "cook");
    const hot = dish("HOT", { flavour: flavour({ chili_heat: 1 }), makeTimeMin: 10 });
    expect(eligible(hot, rules).ok).toBe(false);
    const opts = ctx(board(card), [hot], { rules, scores: scored([[hot, 0.99]]) });
    expect(swapOptions(at("cook"), "spicier", opts)).toBeNull();
    const chips = swapChips(at("cook"), opts);
    expect(kinds(chips)).not.toContain("spicier");
    for (const c of chips) expect(c.dish.dishId).not.toBe("HOT/ref");
  });
});

describe("swaps: dietary safety on the real seed catalog (AC-07-17, AC-07-23) [safety]", () => {
  const catalog = loadSeedCatalog();

  it("no swap option ever breaks a rule, a limit or has unknown composition", () => {
    const rand = seededRandom(45);
    const hungers: Hunger[] = ["peckish", "hungry", "starving"];
    let checked = 0;
    for (let i = 0; i < 60; i++) {
      const rules = { ...makeRules(randomRuleSet(rand)), heat: (["not_spicy", "mild", "medium", "hot", "extra_hot"] as const)[i % 5] };
      const hunger = hungers[i % 3];
      const homes: TodayHome[] = [{ countryCode: "JP", cuisineRegion: "East Asia" }];
      const today = rankToday({ catalog, rules, profile, homes, favourites: [], hunger, previousPicks: [], seed: i, config });
      const history: TasteHistory = { homes, eaten: [], loved: [], liked: [] };
      for (const segment of ["cook", "eat"] as const) {
        for (let index = 0; index < today[segment].length; index++) {
          for (const opt of swapChips({ segment, index }, { catalog, rules, profile, hunger, config, today, history })) {
            expect(eligible(opt.dish, rules).ok, `${opt.kind} → ${opt.dish.dishId}`).toBe(true);
            if (hunger !== "peckish") expect(opt.dish.mealRole).toBe("main");
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  }, 60_000);
});
