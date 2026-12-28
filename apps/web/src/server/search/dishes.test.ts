/**
 * Issue #52, AC-08-07 (and AC-01-10): catalog dish search. Tiers follow the pipeline matcher
 * (pipeline/src/flavor_pipeline/match/tiers.py): exact, alias, fuzzy_high (score >= 90 AND country agreement, never
 * for Vietnamese dishes); `partial` is the type-ahead tier for a name that starts with the typed text and is never a
 * confident match.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  buildDishIndex,
  MAX_DISH_RESULTS,
  MIN_QUERY_LENGTH,
  searchDishes,
  type DishAliasRow,
  type DishRow,
  type DishSearchNameRow,
} from "./dishes";

const dish = (dish_id: string, canonical_name: string, country_code: string | null, variant_label?: string): DishRow => ({
  dish_id,
  canonical_name,
  variant_label: variant_label ?? null,
  country_code,
});

const DISHES: DishRow[] = [
  dish("EA-KR-001", "Bibimbap", "KR"),
  dish("EA-KR-002", "Kimchi jjigae", "KR"),
  dish("SEA-TH-001", "Pad thai", "TH"),
  dish("SEA-VN-001", "Bun cha", "VN"),
  dish("SEA-VN-002", "Bun bo Hue", "VN"),
  dish("EA-CN-001", "Mapo tofu", "CN"),
  dish("EA-CN-002", "Xiao long bao (soup dumplings)", "CN"),
  dish("EA-TW-001", "Beef noodle soup", "TW"),
  dish("SEA-SG-001", "Kaya toast / roti kaya", "SG"),
  dish("EA-JP-001", "Ramen", "JP", "Tonkotsu"),
  dish("EA-JP-002", "Ramen", "JP", "Shoyu"),
  dish("XX-000-001", "Mystery stew", null),
];

const ALIASES: DishAliasRow[] = [
  { dish_id: "EA-KR-001", alias: "비빔밥" },
  { dish_id: "EA-CN-001", alias: "Mapo doufu" },
  { dish_id: "EA-KR-002", alias: "Kimchi stew" },
];

const index = buildDishIndex(DISHES, ALIASES);
const ids = (r: { dishId: string }[]) => r.map((x) => x.dishId);

describe("searchDishes", () => {
  it(`needs at least ${MIN_QUERY_LENGTH} characters`, () => {
    expect(MIN_QUERY_LENGTH).toBe(2);
    expect(searchDishes(index, "b", { homes: [] })).toEqual({ results: [], confident: false });
    expect(searchDishes(index, "  b  ", { homes: [] })).toEqual({ results: [], confident: false });
    expect(searchDishes(index, "!!", { homes: [] })).toEqual({ results: [], confident: false });
    expect(searchDishes(index, "bi", { homes: [] }).results.length).toBeGreaterThan(0);
  });

  it("finds an exact name, ignoring case, accents, spacing and punctuation", () => {
    const r = searchDishes(index, "  MAPO-TOFU ", { homes: [] });
    expect(r.results[0]).toEqual({ dishId: "EA-CN-001", tier: "exact" });
    expect(r.confident).toBe(true);
    expect(searchDishes(index, "mapotofu", { homes: [] }).results[0].tier).toBe("exact");
  });

  it("finds a dish by an alias from the catalog's alias table, in any script", () => {
    expect(searchDishes(index, "mapo doufu", { homes: [] }).results[0]).toEqual({ dishId: "EA-CN-001", tier: "alias" });
    expect(searchDishes(index, "비빔밥", { homes: [] }).results[0]).toEqual({ dishId: "EA-KR-001", tier: "alias" });
    expect(searchDishes(index, "kimchi stew", { homes: [] }).confident).toBe(true);
  });

  it("finds a dish by one of its own alternative names (bracket-stripped or a '/' part)", () => {
    expect(searchDishes(index, "xiao long bao", { homes: [] }).results[0]).toEqual({
      dishId: "EA-CN-002",
      tier: "alias",
    });
    expect(searchDishes(index, "roti kaya", { homes: [] }).results[0]).toEqual({ dishId: "SEA-SG-001", tier: "alias" });
  });

  it("finds a dish by name plus variant label", () => {
    expect(searchDishes(index, "ramen shoyu", { homes: [] }).results[0]).toEqual({ dishId: "EA-JP-002", tier: "alias" });
  });

  it("lists every variant of an exact name", () => {
    const r = searchDishes(index, "ramen", { homes: [] });
    expect(ids(r.results).sort()).toEqual(["EA-JP-001", "EA-JP-002"]);
    expect(r.results.every((x) => x.tier === "exact")).toBe(true);
  });

  describe("fuzzy requires country agreement", () => {
    it("matches a misspelling when the dish's country is one of the user's homes", () => {
      const r = searchDishes(index, "phad thai", { homes: ["TH"] });
      expect(r.results[0]).toEqual({ dishId: "SEA-TH-001", tier: "fuzzy_high" });
      expect(r.confident).toBe(true);
    });

    it("does not match the same misspelling without agreement", () => {
      expect(searchDishes(index, "phad thai", { homes: ["JP"] })).toEqual({ results: [], confident: false });
      expect(searchDishes(index, "phad thai", { homes: [] })).toEqual({ results: [], confident: false });
    });

    it("treats Greater China (HK, MO, TW) as one, and North and South Korea as one", () => {
      expect(searchDishes(index, "mapo tofuu", { homes: ["TW"] }).results[0]).toEqual({
        dishId: "EA-CN-001",
        tier: "fuzzy_high",
      });
      expect(searchDishes(index, "beef noodle soupp", { homes: ["CN"] }).results[0].tier).toBe("fuzzy_high");
      expect(searchDishes(index, "kimchi jigae", { homes: ["KP"] }).results[0]).toEqual({
        dishId: "EA-KR-002",
        tier: "fuzzy_high",
      });
    });

    it("needs a score of at least 90", () => {
      // bibimbap vs bibimbop scores 87.5
      expect(searchDishes(index, "bibimbop", { homes: ["KR"] }).results).toEqual([]);
    });

    it("never fuzzy-matches a Vietnamese dish (bun names one letter apart differ)", () => {
      expect(searchDishes(index, "bun chaa", { homes: ["VN"] }).results).toEqual([]);
      expect(searchDishes(index, "bun cha", { homes: ["VN"] }).results[0]).toEqual({
        dishId: "SEA-VN-001",
        tier: "exact",
      });
    });

    it("never fuzzy-matches a dish with no country", () => {
      expect(searchDishes(index, "mystery stew", { homes: ["US"] }).results[0].tier).toBe("exact");
      expect(searchDishes(index, "mystery steww", { homes: ["US"] }).results).toEqual([]);
    });
  });

  it("suggests names that start with the typed text, but never as a confident match", () => {
    const r = searchDishes(index, "bun", { homes: [] });
    expect(ids(r.results).sort()).toEqual(["SEA-VN-001", "SEA-VN-002"]);
    expect(r.results.every((x) => x.tier === "partial")).toBe(true);
    expect(r.confident).toBe(false);
    // a later word of the name, and an alias, also count
    expect(ids(searchDishes(index, "thai", { homes: [] }).results)).toEqual(["SEA-TH-001"]);
    expect(ids(searchDishes(index, "doufu", { homes: [] }).results)).toEqual(["EA-CN-001"]);
  });

  it("ranks exact before partial and returns at most 5 results", () => {
    const many = buildDishIndex(
      [
        dish("A-1", "Curry", "IN"),
        ...Array.from({ length: 8 }, (_, i) => dish(`A-${i + 2}`, `Curry laksa ${i}`, "MY")),
      ],
      [],
    );
    const r = searchDishes(many, "curry", { homes: [] });
    expect(MAX_DISH_RESULTS).toBe(5);
    expect(r.results).toHaveLength(5);
    expect(r.results[0]).toEqual({ dishId: "A-1", tier: "exact" });
    expect(r.results.slice(1).every((x) => x.tier === "partial")).toBe(true);
  });

  it("puts dishes from the user's homes first within a tier", () => {
    const twoCurries = buildDishIndex([dish("A-1", "Curry", "IN"), dish("A-2", "Curry", "JP")], []);
    expect(ids(searchDishes(twoCurries, "curry", { homes: ["JP"] }).results)).toEqual(["A-2", "A-1"]);
    expect(ids(searchDishes(twoCurries, "curry", { homes: [] }).results)).toEqual(["A-1", "A-2"]);
  });

  it("lists each dish once, under its strongest tier", () => {
    const r = searchDishes(index, "mapo tofu", { homes: ["CN"] });
    expect(r.results.filter((x) => x.dishId === "EA-CN-001")).toEqual([{ dishId: "EA-CN-001", tier: "exact" }]);
  });

  describe("issue #173: spaces inside a name are ignored from a word start", () => {
    const pots = buildDishIndex(
      [
        dish("EA-CN-101", "Chongqing hot pot", "CN"),
        dish("EA-CN-102", "Mongolian hot pot", "CN"),
        dish("EA-CN-103", "Cantonese dim sum", "CN"),
        dish("EU-GB-101", "Lancashire hotpot", "GB"),
      ],
      [{ dish_id: "EA-CN-102", alias: "Little sheep hot pot" }],
    );

    it("'hotpot' finds names with 'hot pot' at a later word, as partial hits", () => {
      const r = searchDishes(pots, "hotpot", { homes: [] });
      expect(ids(r.results).sort()).toEqual(["EA-CN-101", "EA-CN-102", "EU-GB-101"]);
      expect(r.results.every((x) => x.tier === "partial")).toBe(true);
      expect(r.confident).toBe(false);
      expect(ids(searchDishes(pots, "dimsum", { homes: [] }).results)).toEqual(["EA-CN-103"]);
      expect(ids(searchDishes(pots, "sheephotpot", { homes: [] }).results)).toEqual(["EA-CN-102"]);
    });

    it("'hot pot' still finds 'Lancashire hotpot'", () => {
      expect(ids(searchDishes(pots, "hot pot", { homes: [] }).results)).toContain("EU-GB-101");
    });

    it("never matches from the middle of a word", () => {
      expect(searchDishes(pots, "otpot", { homes: [] }).results).toEqual([]);
      expect(searchDishes(pots, "ot pot", { homes: [] }).results).toEqual([]);
      expect(searchDishes(pots, "imsum", { homes: [] }).results).toEqual([]);
    });
  });

  describe("issue #176: search names in any script (dish_search_names)", () => {
    // Braised pork rice: traditional and simplified Chinese, pinyin; pad thai in Thai; a long Chinese name
    const TRAD = "\u6ef7\u8089\u98ef";
    const SIMP = "\u5364\u8089\u996d";
    const THAI = "\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22";
    const LONG = "\u56db\u5ddd\u98ce\u5473\u9178\u83dc\u9c7c\u7f8a\u8089\u6c64";
    const LONG_TYPO = "\u56db\u5ddd\u98ce\u5473\u9178\u83dc\u9c7c\u7f8a\u8089\u9762";
    const NAMES: DishSearchNameRow[] = [
      { dish_id: "EA-TW-101", name: "Braised pork rice", lang: "en", kind: "english" },
      { dish_id: "EA-TW-101", name: TRAD, lang: "zh-Hant", kind: "native" },
      { dish_id: "EA-TW-101", name: SIMP, lang: "zh-Hans", kind: "variant" },
      { dish_id: "EA-TW-101", name: "lu rou fan", lang: "zh-Latn-pinyin", kind: "variant" },
      { dish_id: "SEA-TH-101", name: THAI, lang: "th", kind: "native" },
      { dish_id: "EA-CN-104", name: LONG, lang: "zh-Hans", kind: "native" },
      { dish_id: "XX-NOPE", name: "Orphan name", lang: "en", kind: "alias" },
    ];
    const multi = buildDishIndex(
      [
        dish("EA-TW-101", "Braised pork rice", "TW"),
        dish("SEA-TH-101", "Pad thai", "TH"),
        dish("EA-CN-104", "Sichuan pickled fish and lamb soup", "CN"),
        dish("EA-CN-105", "Lu rou fan", "CN"),
      ],
      [{ dish_id: "SEA-TH-101", alias: "Phat thai" }],
      NAMES,
    );
    const top = (q: string, homes: string[] = []) => searchDishes(multi, q, { homes }).results[0];

    it("traditional, simplified, pinyin and English find the same dish with confidence", () => {
      for (const q of [TRAD, SIMP, "lu rou fan", "Braised pork rice"]) {
        const r = searchDishes(multi, q, { homes: [] });
        expect(r.confident).toBe(true);
        expect(ids(r.results)).toContain("EA-TW-101");
      }
      expect(top(TRAD)).toMatchObject({ dishId: "EA-TW-101", tier: "alias" });
      expect(top(SIMP)).toMatchObject({ dishId: "EA-TW-101", tier: "alias" });
      expect(top("braised pork rice")).toMatchObject({ dishId: "EA-TW-101", tier: "exact" });
      // a dish whose English name is the pinyin is an exact match; the other dish's pinyin variant is an alias
      const both = searchDishes(multi, "luroufan", { homes: [] }).results;
      expect(both.map((x) => [x.dishId, x.tier])).toEqual([
        ["EA-CN-105", "exact"],
        ["EA-TW-101", "alias"],
      ]);
    });

    it("a Thai name finds its dish, and dish_aliases still count", () => {
      expect(top(THAI)).toMatchObject({ dishId: "SEA-TH-101", tier: "alias" });
      expect(top("phat thai")).toMatchObject({ dishId: "SEA-TH-101", tier: "alias" });
    });

    it("shows the native name when the query matched a native name or variant", () => {
      expect(top(TRAD).native).toEqual({ name: TRAD, lang: "zh-Hant" });
      expect(top(SIMP).native).toEqual({ name: SIMP, lang: "zh-Hans" });
      // a romanised variant shows the dish's native name in its own script
      const pinyin = searchDishes(multi, "lu rou fan", { homes: [] }).results.find((x) => x.dishId === "EA-TW-101");
      expect(pinyin?.native).toEqual({ name: TRAD, lang: "zh-Hant" });
      expect(top(THAI).native).toEqual({ name: THAI, lang: "th" });
      // an English or alias match shows none
      expect(top("braised pork rice").native).toBeUndefined();
      expect(top("phat thai").native).toBeUndefined();
    });

    it("a 2-character prefix of a Chinese name suggests it, without spaces", () => {
      const r = searchDishes(multi, TRAD.slice(0, 2), { homes: [] });
      expect(r.results).toEqual([{ dishId: "EA-TW-101", tier: "partial", native: { name: TRAD, lang: "zh-Hant" } }]);
      expect(r.confident).toBe(false);
      expect(ids(searchDishes(multi, SIMP.slice(0, 2), { homes: [] }).results)).toEqual(["EA-TW-101"]);
      expect(ids(searchDishes(multi, THAI.slice(0, 4), { homes: [] }).results)).toEqual(["SEA-TH-101"]);
    });

    it("a fragment from the middle of a name does not match", () => {
      expect(searchDishes(multi, TRAD.slice(1), { homes: [] }).results).toEqual([]);
      expect(searchDishes(multi, THAI.slice(3), { homes: [] }).results).toEqual([]);
      expect(searchDishes(multi, "ou fan", { homes: [] }).results).toEqual([]);
    });

    it("typo tolerance stays for Latin-script names only", () => {
      // one character off in a 10-character Chinese name would score 90; it is not a fuzzy match
      expect(searchDishes(multi, LONG_TYPO, { homes: ["CN"] }).results).toEqual([]);
      expect(top(LONG, ["CN"])).toMatchObject({ dishId: "EA-CN-104", tier: "alias" });
      expect(top("braised pork ricee", ["TW"])).toMatchObject({ dishId: "EA-TW-101", tier: "fuzzy_high" });
    });

    it("ignores names of dishes that are not in the catalog", () => {
      expect(searchDishes(multi, "orphan name", { homes: [] }).results).toEqual([]);
    });
  });
});

// Issue #365 (docs/features/08-ai.md AC-08-27): a romanised match shows the same native name as the card: the native
// row with the lowest `native_rank` whose name is not the English name; without ranks, the source order catalog,
// wikidata, worldcuisines, llm_draft, then language tag, then name. Never the database row order.
// Interface fixed here: `DishSearchNameRow.native_rank` (number | null) and `DishSearchNameRow.source`.
describe("the native name a romanised match shows (AC-08-27, #365)", () => {
  const TRAD = "\u6ef7\u8089\u98ef";
  const SIMP = "\u5364\u8089\u996d";
  type RankedRow = DishSearchNameRow & { native_rank?: number | null; source?: string };
  const rows = (natives: RankedRow[]): DishSearchNameRow[] =>
    [
      { dish_id: "EA-TW-901", name: "Test pork rice", lang: "en", kind: "english", source: "catalog" },
      ...natives,
      { dish_id: "EA-TW-901", name: "lu rou fan", lang: "zh-Latn-pinyin", kind: "variant", source: "generated" },
    ] as RankedRow[] as DishSearchNameRow[];
  const pinyinNative = (natives: RankedRow[]) => {
    const idx = buildDishIndex([dish("EA-TW-901", "Test pork rice", "TW")], [], rows(natives));
    return searchDishes(idx, "lu rou fan", { homes: [] }).results.find((x) => x.dishId === "EA-TW-901")?.native;
  };

  it("shows the rank-1 native name, whichever row comes first", () => {
    const trad: RankedRow = { dish_id: "EA-TW-901", name: TRAD, lang: "zh-Hant", kind: "native", source: "wikidata", native_rank: 2 };
    const simp: RankedRow = { dish_id: "EA-TW-901", name: SIMP, lang: "zh-Hans", kind: "native", source: "catalog", native_rank: 1 };
    expect(pinyinNative([trad, simp])).toEqual({ name: SIMP, lang: "zh-Hans" });
    expect(pinyinNative([simp, trad])).toEqual({ name: SIMP, lang: "zh-Hans" });
  });

  it("skips a rank-1 name spelled like the English name", () => {
    const english: RankedRow = { dish_id: "EA-TW-901", name: "Test Pork Rice", lang: "zh-Latn", kind: "native", source: "wikidata", native_rank: 1 };
    const trad: RankedRow = { dish_id: "EA-TW-901", name: TRAD, lang: "zh-Hant", kind: "native", source: "wikidata", native_rank: 2 };
    expect(pinyinNative([english, trad])).toEqual({ name: TRAD, lang: "zh-Hant" });
    expect(pinyinNative([trad, english])).toEqual({ name: TRAD, lang: "zh-Hant" });
  });

  it("without ranks uses the source order, then language tag, then name, whichever row comes first", () => {
    const trad: RankedRow = { dish_id: "EA-TW-901", name: TRAD, lang: "zh-Hant", kind: "native", source: "wikidata" };
    const simp: RankedRow = { dish_id: "EA-TW-901", name: SIMP, lang: "zh-Hans", kind: "native", source: "wikidata" };
    const draft: RankedRow = { dish_id: "EA-TW-901", name: "\u9c81\u8089\u996d", lang: "zh", kind: "native", source: "llm_draft" };
    // both Wikidata: zh-Hans sorts before zh-Hant
    for (const order of [[trad, simp, draft], [draft, trad, simp], [simp, draft, trad]]) {
      expect(pinyinNative(order)).toEqual({ name: SIMP, lang: "zh-Hans" });
    }
    const corrected: RankedRow = { dish_id: "EA-TW-901", name: TRAD, lang: "zh-Hant", kind: "native", source: "catalog" };
    expect(pinyinNative([simp, draft, corrected])).toEqual({ name: TRAD, lang: "zh-Hant" });
    expect(pinyinNative([corrected, simp, draft])).toEqual({ name: TRAD, lang: "zh-Hant" });
  });
});
