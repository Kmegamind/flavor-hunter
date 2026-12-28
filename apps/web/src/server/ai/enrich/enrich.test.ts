/**
 * Issue #98: AI enrichment of Swipe cards, native names and neutral descriptions (docs/features/08-ai.md AC-08-21 to
 * AC-08-23, AC-08-06; 03-swipe.md AC-03-22). The AI call is mocked: nothing here reaches DeepSeek. Native text is
 * written as Unicode escapes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../../engine/eligibility/test-fixtures";
import type { Dish } from "../../../engine/types";
import { placeIndex } from "../../places/places";
import type { AiCacheStore, CacheRef, CachedOutput } from "../cache";
import type { AiOutcome } from "../config";
import type { AiRequest, AiResult } from "../run";
import { matchesSchema } from "../schema";
import {
  CATALOG_NATIVE_SOURCES,
  ENRICH_SCHEMA,
  MAX_ENRICH_DISHES,
  buildEnrichment,
  enrichResponse,
  type CatalogNativeName,
  type EnrichDeps,
  type EnrichOutput,
} from "./enrich";

const USER = "00000000-0000-4000-a000-00000000000b";
const PLACES = placeIndex([{ iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] }]);
const PAD_THAI = "\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22";
const BIBIMBAP = "\ube44\ube54\ubc25";
const RAMEN_KATA = "\u30e9\u30fc\u30e1\u30f3";
const KHAO_SOI = "\u0e02\u0e49\u0e32\u0e27\u0e0b\u0e2d\u0e22";
const LAKSA_JAWI = "\u0644\u0627\u0643\u0633\u0627";

function dish(n: number, overrides: Partial<Dish> = {}): Dish {
  return makeDish({
    dishId: `T-${n}/ref`,
    conceptId: `T-${n}`,
    canonicalName: `Dish ${n}`,
    countryCode: "XT",
    region: `Region ${n}`,
    flavourGrammar: { base: [], body: [{ ingredient: `Ingredient ${n}`, prominence: 1, drives: [] }], accent: [] },
    ...overrides,
  });
}

/** An in-memory shared cache that records every read and write. */
function memoryCache() {
  const rows = new Map<string, CachedOutput>();
  const reads: CacheRef[] = [];
  const writes: CacheRef[] = [];
  const store: AiCacheStore = {
    async read(ref) {
      reads.push(ref);
      return rows.get(ref.keyHash) ?? null;
    },
    async write(ref, value) {
      writes.push(ref);
      rows.set(ref.keyHash, value);
    },
  };
  return { store, rows, reads, writes };
}

type AiMock = ReturnType<typeof vi.fn<(r: AiRequest<EnrichOutput>, j: (d: EnrichOutput) => AiOutcome) => Promise<AiResult<EnrichOutput>>>>;

function setup(opts: {
  dishes: Dish[];
  native?: Record<string, CatalogNativeName[]>;
  answer?: (request: AiRequest<EnrichOutput>) => AiResult<EnrichOutput>;
}) {
  const cache = memoryCache();
  const ai: AiMock = vi.fn(async (request) =>
    opts.answer ? opts.answer(request) : { ok: false as const, outcome: "error" as const, data: request.fallback },
  );
  const logCacheHit = vi.fn(async () => {});
  const deps: EnrichDeps = {
    userId: async () => USER,
    eligibleDishes: async () => new Map(opts.dishes.map((d) => [d.dishId, d])),
    catalogNativeNames: async (ids) =>
      new Map(ids.filter((id) => opts.native?.[id]).map((id) => [id, opts.native![id]])),
    places: async () => PLACES,
    cache: cache.store,
    now: () => new Date("2026-12-19T12:00:00Z"),
    ai,
    logCacheHit,
  };
  return { deps, ai, cache, logCacheHit };
}

/** The model answers every dish in the prompt with `item(ref, facts)`. */
function answering(item: (ref: string, facts: Record<string, unknown>) => Omit<EnrichOutput["dishes"][number], "ref">) {
  return (request: AiRequest<EnrichOutput>): AiResult<EnrichOutput> => ({
    ok: true,
    outcome: "ok",
    data: {
      dishes: (request.context.dishes ?? []).map((f) => ({ ref: String(f.ref), ...item(String(f.ref), f as Record<string, unknown>) })),
    },
  });
}

const GOOD_DESCRIPTION = "Rice noodles stir-fried with tamarind and crushed peanuts.";

describe("buildEnrichment", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks for all 10 batch dishes in one call (AC-08-23)", async () => {
    const dishes = Array.from({ length: MAX_ENRICH_DISHES }, (_, i) => dish(i + 1));
    const { deps, ai } = setup({ dishes, answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });

    const out = await buildEnrichment(USER, dishes.map((d) => d.dishId), deps);

    expect(ai).toHaveBeenCalledTimes(1);
    const request = ai.mock.calls[0][0];
    expect(request.kind).toBe("enrich");
    expect(request.context.dishes).toHaveLength(10);
    expect(out).toHaveLength(10);
    expect(out.every((e) => e.description?.text === GOOD_DESCRIPTION && e.description.source === "generated")).toBe(true);
  });

  it("sends only dish facts: no user id, and only the `dishes` prompt field (AC-08-04)", async () => {
    const { deps, ai } = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    await buildEnrichment(USER, ["T-1/ref"], deps);
    const request = ai.mock.calls[0][0];
    expect(Object.keys(request.context)).toEqual(["dishes"]);
    expect(JSON.stringify(request.context)).not.toContain(USER);
    expect(request.context.dishes![0]).toMatchObject({ name: "Dish 1", place: "Testland", needsNativeName: true });
  });

  it("enriches only dishes the eligibility entry point hands out for Swipe", async () => {
    const { deps, ai } = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    const out = await buildEnrichment(USER, ["T-1/ref", "T-9/not-eligible"], deps);
    expect(out.map((e) => e.dishId)).toEqual(["T-1/ref"]);
    expect(ai.mock.calls[0][0].context.dishes).toHaveLength(1);
  });

  it("keeps a generated native name whose script matches its tag, marked as generated (AC-08-21, AC-08-22)", async () => {
    const { deps } = setup({ dishes: [dish(1, { canonicalName: "Pad thai" })], answer: answering(() => ({ native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION })) });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.nativeName).toEqual({ text: PAD_THAI, lang: "th", source: "generated" });
  });

  it("drops a generated native name whose script does not match its tag, and keeps the description", async () => {
    const { deps } = setup({ dishes: [dish(1, { canonicalName: "Bibimbap" })], answer: answering(() => ({ native_name: BIBIMBAP, lang: "ja", description: GOOD_DESCRIPTION })) });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.nativeName).toBeNull();
    expect(e.description?.text).toBe(GOOD_DESCRIPTION);
  });

  it("drops a generated native name that is the English name again", async () => {
    const { deps } = setup({ dishes: [dish(1, { canonicalName: "Pot-au-feu" })], answer: answering(() => ({ native_name: "Pot au feu", lang: "fr", description: GOOD_DESCRIPTION })) });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.nativeName).toBeNull();
  });

  it("a Wikidata native name wins over a generated one, and is not asked for (AC-08-21)", async () => {
    const { deps, ai } = setup({
      dishes: [dish(1, { canonicalName: "Ramen" })],
      native: {
        "T-1/ref": [
          { name: "Ramen noodles", lang: "ja-Latn", source: "llm_draft" },
          { name: RAMEN_KATA, lang: "ja", source: "wikidata" },
        ],
      },
      answer: answering(() => ({ native_name: "\u62c9\u9eba", lang: "ja", description: GOOD_DESCRIPTION })),
    });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.nativeName).toEqual({ text: RAMEN_KATA, lang: "ja", source: "wikidata" });
    expect(ai.mock.calls[0][0].context.dishes![0]).toMatchObject({ needsNativeName: false });
  });

  it("any catalog native name wins over a generated one", async () => {
    const { deps } = setup({
      dishes: [dish(1, { canonicalName: "Pad thai" })],
      native: { "T-1/ref": [{ name: PAD_THAI, lang: "th", source: "llm_draft" }] },
      answer: answering(() => ({ native_name: "\u0e1c\u0e31\u0e14", lang: "th", description: GOOD_DESCRIPTION })),
    });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.nativeName).toEqual({ text: PAD_THAI, lang: "th", source: "llm_draft" });
  });

  it("drops a description with a banned term; the card keeps its catalog text", async () => {
    const { deps, ai } = setup({ dishes: [dish(1), dish(2)], answer: answering((ref) => ({ native_name: null, lang: null, description: ref === "1" ? "An exotic noodle dish." : GOOD_DESCRIPTION })) });
    const out = await buildEnrichment(USER, ["T-1/ref", "T-2/ref"], deps);
    expect(out[0].description).toBeNull();
    expect(out[1].description?.text).toBe(GOOD_DESCRIPTION);
    // the judged outcome the ai_calls row records
    const judge = ai.mock.calls[0][1];
    expect(judge({ dishes: [{ ref: "1", native_name: null, lang: null, description: "An exotic noodle dish." }] })).toBe("banned_term");
    expect(judge({ dishes: [{ ref: "1", native_name: BIBIMBAP, lang: "ja", description: GOOD_DESCRIPTION }] })).toBe("invalid");
    expect(judge({ dishes: [{ ref: "1", native_name: null, lang: null, description: GOOD_DESCRIPTION }] })).toBe("ok");
  });

  it("a failed call leaves catalog text only, and still returns catalog native names", async () => {
    const { deps } = setup({ dishes: [dish(1)], native: { "T-1/ref": [{ name: PAD_THAI, lang: "th", source: "wikidata" }] } });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e).toEqual({ dishId: "T-1/ref", nativeName: { text: PAD_THAI, lang: "th", source: "wikidata" }, description: null });
  });

  it("caches each dish in the shared cache and serves it to the next user without a call (AC-08-06)", async () => {
    const first = setup({ dishes: [dish(1, { canonicalName: "Pad thai" })], answer: answering(() => ({ native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION })) });
    await buildEnrichment(USER, ["T-1/ref"], first.deps);
    expect(first.cache.writes).toHaveLength(1);
    expect(first.cache.writes[0].userId).toBeNull();
    expect(first.cache.writes[0].kind).toBe("enrich");

    const second = setup({ dishes: [dish(1, { canonicalName: "Pad thai" }), dish(2)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    for (const [k, v] of first.cache.rows) second.cache.rows.set(k, v);
    const out = await buildEnrichment("00000000-0000-4000-a000-00000000000c", ["T-1/ref", "T-2/ref"], second.deps);
    // only the dish not cached goes to the model
    expect(second.ai).toHaveBeenCalledTimes(1);
    expect(second.ai.mock.calls[0][0].context.dishes!.map((d) => d.name)).toEqual(["Dish 2"]);
    expect(out[0].nativeName).toEqual({ text: PAD_THAI, lang: "th", source: "generated" });
  });

  it("makes no call when every dish is cached, and logs one cached ai_call", async () => {
    const first = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    await buildEnrichment(USER, ["T-1/ref"], first.deps);
    const second = setup({ dishes: [dish(1)] });
    for (const [k, v] of first.cache.rows) second.cache.rows.set(k, v);
    const [e] = await buildEnrichment(USER, ["T-1/ref"], second.deps);
    expect(second.ai).not.toHaveBeenCalled();
    expect(second.logCacheHit).toHaveBeenCalledTimes(1);
    expect(e.description?.text).toBe(GOOD_DESCRIPTION);
  });

  it("re-checks a cached row: one that no longer passes is a miss", async () => {
    const { deps, cache, ai } = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    await buildEnrichment(USER, ["T-1/ref"], deps);
    const [hash] = [...cache.rows.keys()];
    cache.rows.set(hash, { model: "m", output: { native_name: null, lang: null, description: "A weird soup." } });
    ai.mockClear();
    await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(ai).toHaveBeenCalledTimes(1);
  });

  it("does not cache a dish whose generated description failed", async () => {
    const { deps, cache } = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: "A weird soup." })) });
    await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(cache.writes).toHaveLength(0);
  });

  it("a failing cache never fails enrichment", async () => {
    const { deps } = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    deps.cache = {
      read: async () => {
        throw new Error("down");
      },
      write: async () => {
        throw new Error("down");
      },
    };
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.description?.text).toBe(GOOD_DESCRIPTION);
  });
});

describe("ENRICH_SCHEMA (AC-08-05)", () => {
  it("accepts the expected shape and refuses extra fields", () => {
    expect(matchesSchema(ENRICH_SCHEMA, { dishes: [{ ref: "1", native_name: null, lang: null, description: "x" }] })).toBe(true);
    expect(matchesSchema(ENRICH_SCHEMA, { dishes: [{ ref: "1", native_name: null, lang: null, description: "x", vegan: true }] })).toBe(false);
    expect(matchesSchema(ENRICH_SCHEMA, { dishes: [{ ref: "1", description: "x" }] })).toBe(false);
  });
});

describe("POST /api/enrich", () => {
  const post = (body: unknown) =>
    new Request("http://localhost/api/enrich", { method: "POST", body: JSON.stringify(body) });

  it("answers 401 when signed out", async () => {
    const { deps } = setup({ dishes: [dish(1)] });
    deps.userId = async () => null;
    expect((await enrichResponse(post({ dishIds: ["T-1/ref"] }), deps)).status).toBe(401);
  });

  it.each([{}, { dishIds: [] }, { dishIds: [1] }, { dishIds: Array.from({ length: 11 }, (_, i) => `d${i}`) }])(
    "answers 400 for %j",
    async (body) => {
      const { deps } = setup({ dishes: [dish(1)] });
      expect((await enrichResponse(post(body), deps)).status).toBe(400);
    },
  );

  it("answers the enrichment per dish", async () => {
    const { deps } = setup({ dishes: [dish(1)], answer: answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION })) });
    const res = await enrichResponse(post({ dishIds: ["T-1/ref"] }), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enrichment: [{ dishId: "T-1/ref", nativeName: null, description: { text: GOOD_DESCRIPTION, source: "generated" } }],
    });
  });

  it("answers 503 without internals when the user's data cannot be read", async () => {
    const { deps } = setup({ dishes: [dish(1)] });
    deps.eligibleDishes = async () => {
      throw new Error("secret internals");
    };
    const res = await enrichResponse(post({ dishIds: ["T-1/ref"] }), deps);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
  });
});

// Polish A2 (docs/features/03-swipe.md AC-03-06, revised in 432b0ac): a version whose `version_note` reads as a
// sentence (8 or more words, or ending with a period) already has its description, so no AI description is requested
// for it; a short note ("with pork") changes nothing. "Not requested" means the dish is left out of the prompt, or its
// facts carry `needsDescription: false`; either way no generated description comes back for it.
describe("no AI description for a version whose note is its description (AC-03-06, polish A2)", () => {
  beforeEach(() => vi.clearAllMocks());

  const SENTENCE_NOTE =
    "Yellow noodles and rice vermicelli in a coconut curry broth with prawns, cockles and tofu puffs.";
  const sentenceDish = (n: number) =>
    dish(n, { conceptVersionCount: 3, variantLabel: "curry version", versionNote: SENTENCE_NOTE });
  const shortDish = (n: number) => dish(n, { conceptVersionCount: 2, variantLabel: "pork version", versionNote: "with pork" });
  const askedForDescription = (request: AiRequest<EnrichOutput> | undefined, name: string) => {
    const facts = (request?.context.dishes ?? []).find((f) => (f as Record<string, unknown>).name === name) as
      | Record<string, unknown>
      | undefined;
    return facts !== undefined && facts.needsDescription !== false;
  };
  const describeAll = answering(() => ({ native_name: null, lang: null, description: GOOD_DESCRIPTION }));

  it("a sentence-note dish with a catalog native name needs nothing: no AI call, no description", async () => {
    const { deps, ai } = setup({
      dishes: [sentenceDish(1)],
      native: { "T-1/ref": [{ name: RAMEN_KATA, lang: "ja", source: "wikidata" }] },
      answer: describeAll,
    });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(ai).not.toHaveBeenCalled();
    expect(e!.description).toBeNull();
    expect(e!.nativeName).toEqual({ text: RAMEN_KATA, lang: "ja", source: "wikidata" });
  });

  it("a sentence-note dish without a native name is not asked for a description, and none comes back", async () => {
    const { deps, ai } = setup({ dishes: [sentenceDish(1)], answer: describeAll });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(askedForDescription(ai.mock.calls[0]?.[0], "Dish 1")).toBe(false);
    expect(e!.description).toBeNull();
  });

  it("a note ending with a period counts as a sentence too", async () => {
    const { deps, ai } = setup({
      dishes: [dish(1, { conceptVersionCount: 2, variantLabel: "pork version", versionNote: "With pork." })],
      answer: describeAll,
    });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(askedForDescription(ai.mock.calls[0]?.[0], "Dish 1")).toBe(false);
    expect(e!.description).toBeNull();
  });

  it("a short note, or a single-version dish, is asked for a description as before (mixed batch, one call)", async () => {
    const { deps, ai } = setup({ dishes: [sentenceDish(1), shortDish(2), dish(3)], answer: describeAll });
    const out = await buildEnrichment(USER, ["T-1/ref", "T-2/ref", "T-3/ref"], deps);
    expect(ai).toHaveBeenCalledTimes(1);
    const request = ai.mock.calls[0]![0];
    expect(askedForDescription(request, "Dish 1")).toBe(false);
    expect(askedForDescription(request, "Dish 2")).toBe(true);
    expect(askedForDescription(request, "Dish 3")).toBe(true);
    expect(out.map((e) => e.description?.text ?? null)).toEqual([null, GOOD_DESCRIPTION, GOOD_DESCRIPTION]);
  });

  it("a single-version concept never uses its note as the description, so it is still asked (AC-03-06 version line)", async () => {
    const { deps, ai } = setup({
      dishes: [dish(1, { conceptVersionCount: 1, variantLabel: null, versionNote: SENTENCE_NOTE })],
      answer: describeAll,
    });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(askedForDescription(ai.mock.calls[0]?.[0], "Dish 1")).toBe(true);
    expect(e!.description?.text).toBe(GOOD_DESCRIPTION);
  });
});

// Issue #365 (docs/features/08-ai.md AC-08-27, AC-08-21; 11-data-model.md AC-11-63): which catalog native name a
// dish shows. The pipeline publishes `native_rank` (1 = show this one) on every `dish_search_names` native row and
// `dishes.native_name_none`; the app holds no language table and never relies on row order.
// Interface these tests fix: `CatalogNativeName.nativeRank` (number | null, from `native_rank`; optional on rows read
// before the migration), `Dish.nativeNameNone` (boolean, from `native_name_none`), and
// `CATALOG_NATIVE_SOURCES` = the fallback order without ranks.
describe("which catalog native name a dish shows (AC-08-27, #365)", () => {
  beforeEach(() => vi.clearAllMocks());

  type Ranked = CatalogNativeName & { nativeRank?: number | null };
  const KANJI_RAMEN = "\u62c9\u9eba";
  const HIRA_RAMEN = "\u3089\u30fc\u3081\u3093";
  const ZH_RAMEN = "\u62c9\u9762";
  const noneDish = (n: number, overrides: Partial<Dish> = {}) =>
    dish(n, { canonicalName: "Pad thai", ...overrides, ...({ nativeNameNone: true } as unknown as Partial<Dish>) });

  /** Every order of `xs` (small lists only). */
  const permutations = <T,>(xs: readonly T[]): T[][] =>
    xs.length <= 1 ? [xs.slice()] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

  async function shown(canonicalName: string, names: Ranked[]) {
    const { deps } = setup({ dishes: [dish(1, { canonicalName })], native: { "T-1/ref": names as CatalogNativeName[] } });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    return e.nativeName;
  }

  it("falls back to the source order catalog, wikidata, worldcuisines, llm_draft", () => {
    expect([...CATALOG_NATIVE_SOURCES]).toEqual(["catalog", "wikidata", "worldcuisines", "llm_draft"]);
  });

  it("shows the row with the lowest native_rank, whatever the input order", async () => {
    const names: Ranked[] = [
      { name: KANJI_RAMEN, lang: "ja", source: "wikidata", nativeRank: 2 },
      { name: RAMEN_KATA, lang: "ja", source: "catalog", nativeRank: 1 },
      { name: ZH_RAMEN, lang: "zh", source: "wikidata", nativeRank: 3 },
      { name: HIRA_RAMEN, lang: "ja", source: "llm_draft", nativeRank: 4 },
    ];
    for (const order of permutations(names)) {
      expect(await shown("Ramen", order)).toEqual({ text: RAMEN_KATA, lang: "ja", source: "catalog" });
    }
  });

  it("the rank wins over the source order: a rank-1 Wikidata label beats a rank-2 draft", async () => {
    const names: Ranked[] = [
      { name: HIRA_RAMEN, lang: "ja", source: "llm_draft", nativeRank: 2 },
      { name: KANJI_RAMEN, lang: "ja", source: "wikidata", nativeRank: 1 },
    ];
    for (const order of permutations(names)) {
      expect(await shown("Ramen", order)).toEqual({ text: KANJI_RAMEN, lang: "ja", source: "wikidata" });
    }
  });

  it("skips a rank-1 name equal to the English name and shows rank 2", async () => {
    const names: Ranked[] = [
      { name: "Laksa", lang: "ms", source: "wikidata", nativeRank: 1 },
      { name: KHAO_SOI, lang: "th", source: "wikidata", nativeRank: 3 },
      { name: LAKSA_JAWI, lang: "ms-Arab", source: "wikidata", nativeRank: 2 },
    ];
    for (const order of permutations(names)) {
      expect(await shown("Laksa", order)).toEqual({ text: LAKSA_JAWI, lang: "ms-Arab", source: "wikidata" });
    }
  });

  it("without ranks orders by source, then language tag, then name (code point), the same on every load", async () => {
    const names: Ranked[] = [
      { name: ZH_RAMEN, lang: "zh", source: "wikidata" },
      { name: HIRA_RAMEN, lang: "ja", source: "llm_draft" },
      { name: KANJI_RAMEN, lang: "ja", source: "wikidata" },
      { name: RAMEN_KATA, lang: "ja", source: "wikidata" },
    ];
    // no catalog row: wikidata first; then lang ja before zh; then name by code point (U+30E9 before U+62C9)
    for (const order of permutations(names)) {
      expect(await shown("Ramen", order)).toEqual({ text: RAMEN_KATA, lang: "ja", source: "wikidata" });
    }
    const withCatalog: Ranked[] = [...names, { name: KANJI_RAMEN, lang: "ja", source: "catalog" }];
    for (const order of permutations(withCatalog).slice(0, 24)) {
      expect(await shown("Ramen", order)).toEqual({ text: KANJI_RAMEN, lang: "ja", source: "catalog" });
    }
  });

  it("a dish marked native_name_none shows no native name and is not asked for one", async () => {
    const { deps, ai } = setup({
      dishes: [noneDish(1)],
      answer: answering(() => ({ native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION })),
    });
    const [e] = await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(e.nativeName).toBeNull();
    expect(ai.mock.calls[0]?.[0].context.dishes?.[0]).toMatchObject({ needsNativeName: false });
    expect(e.description?.text).toBe(GOOD_DESCRIPTION);
  });

  it("a dish marked native_name_none ignores catalog rows and a generated name cached before the flag", async () => {
    // an older cache row: written while the dish still asked for a native name
    const before = setup({
      dishes: [dish(1, { canonicalName: "Pad thai" })],
      answer: answering(() => ({ native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION })),
    });
    await buildEnrichment(USER, ["T-1/ref"], before.deps);
    expect(before.cache.writes).toHaveLength(1);

    const after = setup({
      dishes: [noneDish(1)],
      native: { "T-1/ref": [{ name: PAD_THAI, lang: "th", source: "wikidata", nativeRank: 1 } as CatalogNativeName] },
      answer: answering(() => ({ native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION })),
    });
    for (const [k, v] of before.cache.rows) after.cache.rows.set(k, v);
    const [e] = await buildEnrichment(USER, ["T-1/ref"], after.deps);
    expect(e.nativeName).toBeNull();
    // every cached row (whatever key the new facts produce) now carries a generated native name: still not shown
    for (const [k] of after.cache.rows) after.cache.rows.set(k, { model: "m", output: { native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION } });
    const [again] = await buildEnrichment(USER, ["T-1/ref"], after.deps);
    expect(again.nativeName).toBeNull();
  });
});
