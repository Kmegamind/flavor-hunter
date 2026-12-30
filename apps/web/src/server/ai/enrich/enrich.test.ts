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
import { withAiCallEvent } from "../lookup/lookup";
import { runJudged } from "../reasons/reasons";
import type { AiCallLogEntry, AiRequest, AiResult } from "../run";
import { matchesSchema } from "../schema";
import {
  CATALOG_NATIVE_SOURCES,
  ENRICH_SCHEMA,
  MAX_ENRICH_DISHES,
  buildEnrichment,
  enrichResponse,
  ENRICH_INSTRUCTIONS,
  type CatalogNativeName,
  type EnrichCheckProps,
  type EnrichDeps,
  type EnrichJudgement,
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

type AiMock = ReturnType<
  typeof vi.fn<(r: AiRequest<EnrichOutput>, j: (d: EnrichOutput) => EnrichJudgement, unchecked: EnrichCheckProps) => Promise<AiResult<EnrichOutput>>>
>;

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
    // the judged outcome the ai_calls row records (AC-08-29: the judge also returns the event's check counts)
    const judge = ai.mock.calls[0][1];
    expect(judge({ dishes: [{ ref: "1", native_name: null, lang: null, description: "An exotic noodle dish." }] }).outcome).toBe("banned_term");
    expect(judge({ dishes: [{ ref: "1", native_name: BIBIMBAP, lang: "ja", description: GOOD_DESCRIPTION }] }).outcome).toBe("invalid");
    expect(judge({ dishes: [{ ref: "1", native_name: null, lang: null, description: GOOD_DESCRIPTION }] }).outcome).toBe("ok");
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

// Issue #374 (docs/features/08-ai.md AC-08-29): which enrichment checks fail, counted on the `ai_call` event.
// Interface these tests fix (the rest of buildEnrichment is unchanged):
//   EnrichCheckProps = { items: number; items_failed: number; failed_checks: Record<string, number> }
//   EnrichJudgement  = { outcome: AiOutcome; eventProps: EnrichCheckProps }
//   EnrichDeps.ai(request, judge: (data) => EnrichJudgement, unchecked: EnrichCheckProps)
//     `unchecked` = the props for a call whose reply is never checked (timeout, error, rate_limited, schema fail).
//   AiCallLogEntry.eventProps?: extra `ai_call` event props; never written to the `ai_calls` row.
//   runJudged(run, write, judge, uncheckedEventProps?): judge may return an outcome or { outcome, eventProps }; the
//     row it writes carries the judged eventProps, or `uncheckedEventProps` when the reply was not judged.
//   withAiCallEvent: the event props are { kind, latency_ms, outcome, cached, ...entry.eventProps }.
// The `ai` dep below wires these exactly as apps/web/src/server/ai/enrich/supabase-deps.ts does, with a fake run in
// place of runAiCall and a recording event logger.
describe("check counts on the ai_call event (AC-08-29, #374)", () => {
  beforeEach(() => vi.clearAllMocks());

  type Reply = (refs: string[]) => EnrichOutput["dishes"];
  type Event = { name: string; props: Record<string, unknown> };
  const ITEM = (ref: string, over: Partial<EnrichOutput["dishes"][number]> = {}) => ({
    ref,
    native_name: null,
    lang: null,
    description: GOOD_DESCRIPTION,
    ...over,
  });
  const CHECK_KEYS = ["items", "items_failed", "failed_checks"];

  /**
   * Enrichment with a fake run: `reply` answers the refs sent to the model, or `failure` makes the run fail the way
   * runAiCall does (it still logs one uncached row with that outcome).
   */
  function eventSetup(opts: {
    dishes: Dish[];
    native?: Record<string, CatalogNativeName[]>;
    reply?: Reply;
    failure?: "timeout" | "error" | "rate_limited" | "invalid";
  }) {
    const base = setup({ dishes: opts.dishes, native: opts.native });
    const rows: AiCallLogEntry[] = [];
    const events: Event[] = [];
    const logRow = withAiCallEvent(
      async (entry) => {
        rows.push(entry);
      },
      async (_userId, name, props) => {
        events.push({ name, props: props as Record<string, unknown> });
      },
    );
    base.deps.ai = (request, judge, unchecked) =>
      runJudged<EnrichOutput>(
        async (log) => {
          const outcome: AiOutcome = opts.failure ?? "ok";
          await log({ userId: USER, kind: "enrich", outcome, latencyMs: 40, model: "deepseek-flash", tokensIn: 10, tokensOut: 20, cached: false });
          if (opts.failure) return { ok: false, outcome: opts.failure, data: request.fallback };
          const refs = (request.context.dishes ?? []).map((f) => String(f.ref));
          return { ok: true, outcome: "ok", data: { dishes: opts.reply ? opts.reply(refs) : refs.map((r) => ITEM(r)) } };
        },
        logRow,
        judge,
        unchecked,
      );
    base.deps.logCacheHit = (userId, model) =>
      logRow({ userId, kind: "enrich", outcome: "ok", latencyMs: 0, model, tokensIn: null, tokensOut: null, cached: true });
    return { ...base, rows, events };
  }

  /** Runs one batch and returns its single ai_call event (and row), checking the props carry no model text or ids. */
  async function run(opts: Parameters<typeof eventSetup>[0]) {
    const s = eventSetup(opts);
    await buildEnrichment(USER, opts.dishes.map((d) => d.dishId), s.deps);
    expect(s.events).toHaveLength(1);
    expect(s.rows).toHaveLength(1);
    const [event] = s.events;
    expect(event.name).toBe("ai_call");
    // the row and the event log the same outcome; the row never carries the new props (no migration)
    expect(s.rows[0].outcome).toBe(event.props.outcome);
    return { ...s, event, props: event.props };
  }

  /** The serialised props hold no dish id, English or native name, description text or user id from the batch. */
  function expectNoText(props: Record<string, unknown>, dishes: Dish[], texts: string[] = []) {
    const serialised = JSON.stringify(props);
    for (const d of dishes) {
      expect(serialised).not.toContain(d.dishId);
      expect(serialised).not.toContain(d.conceptId);
      expect(serialised).not.toContain(d.canonicalName);
    }
    for (const t of [USER, GOOD_DESCRIPTION, ...texts]) expect(serialised).not.toContain(t);
  }

  const three = () => [dish(1, { canonicalName: "Pot-au-feu" }), dish(2), dish(3)];

  it("an echoed English native name alone logs ok, items 3, items_failed 0 and one same_as_english", async () => {
    const dishes = three();
    const { props, rows } = await run({
      dishes,
      reply: (refs) => refs.map((r) => (r === "1" ? ITEM(r, { native_name: "Pot au feu", lang: "fr" }) : ITEM(r))),
    });
    expect(props).toEqual({
      kind: "enrich",
      latency_ms: 40,
      outcome: "ok",
      cached: false,
      items: 3,
      items_failed: 0,
      failed_checks: { "native_name.same_as_english": 1 },
    });
    expect(rows[0].outcome).toBe("ok");
    expectNoText(props, dishes, ["Pot au feu"]);
  });

  it("the judge itself returns ok for a batch whose only failure is same_as_english", async () => {
    const dishes = [dish(1, { canonicalName: "Pot-au-feu" })];
    const s = eventSetup({ dishes });
    const ai = vi.fn(s.deps.ai);
    s.deps.ai = ai;
    await buildEnrichment(USER, ["T-1/ref"], s.deps);
    const judge = ai.mock.calls[0]![1];
    expect(judge({ dishes: [ITEM("1", { native_name: "Pot au feu", lang: "fr" })] })).toEqual({
      outcome: "ok",
      eventProps: { items: 1, items_failed: 0, failed_checks: { "native_name.same_as_english": 1 } },
    });
  });

  // One failing check on dish 1 of a 3-dish batch; dishes 2 and 3 pass.
  const longText = `${Array.from({ length: 31 }, () => "rice").join(" ")}.`;
  it.each([
    ["native_name.missing", { native_name: PAD_THAI, lang: null }, "invalid", [PAD_THAI]],
    ["native_name.missing", { native_name: null, lang: "th" }, "invalid", []],
    ["native_name.script_mismatch", { native_name: BIBIMBAP, lang: "ja" }, "invalid", [BIBIMBAP]],
    ["description.empty", { description: "   " }, "invalid", []],
    ["description.multi_line", { description: "Rice noodles.\nWith peanuts." }, "invalid", ["Rice noodles."]],
    ["description.banned_term", { description: "An exotic noodle dish." }, "banned_term", ["An exotic noodle dish."]],
    ["description.sentences", { description: "Noodles. Broth. Pork on top." }, "invalid", ["Noodles. Broth."]],
    ["description.sentences", { description: "..." }, "invalid", []],
    ["description.too_long", { description: longText }, "invalid", [longText]],
    ["description.not_neutral", { description: "Noodles you eat with chopsticks." }, "invalid", ["Noodles you eat"]],
  ] as const)("%s on one dish: items_failed 1, that code once, outcome %s (%j)", async (code, over, outcome, texts) => {
    const dishes = three();
    const { props } = await run({ dishes, reply: (refs) => refs.map((r) => (r === "1" ? ITEM(r, over) : ITEM(r))) });
    expect(props).toEqual({
      kind: "enrich",
      latency_ms: 40,
      outcome,
      cached: false,
      items: 3,
      items_failed: 1,
      failed_checks: { [code]: 1 },
    });
    expectNoText(props, dishes, [...texts]);
  });

  it("banned_term on one dish and too_long on another: outcome banned_term, items_failed 2, both codes", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) =>
        refs.map((r) =>
          r === "1" ? ITEM(r, { description: "A weird soup." }) : r === "2" ? ITEM(r, { description: longText }) : ITEM(r),
        ),
    });
    expect(props).toMatchObject({
      outcome: "banned_term",
      items: 3,
      items_failed: 2,
      failed_checks: { "description.banned_term": 1, "description.too_long": 1 },
    });
    expect(Object.keys(props.failed_checks as object).sort()).toEqual(["description.banned_term", "description.too_long"]);
  });

  it("a dish failing both parts counts once in items_failed and adds one code per part", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) =>
        refs.map((r) => (r === "2" ? ITEM(r, { native_name: BIBIMBAP, lang: "ja", description: "Noodles you eat with chopsticks." }) : ITEM(r))),
    });
    expect(props).toMatchObject({
      outcome: "invalid",
      items: 3,
      items_failed: 1,
      failed_checks: { "native_name.script_mismatch": 1, "description.not_neutral": 1 },
    });
    expect(Object.keys(props.failed_checks as object)).toHaveLength(2);
  });

  it("counts codes across dishes and only the first failing check of each part", async () => {
    const dishes = [dish(1), dish(2), dish(3), dish(4)];
    const { props } = await run({
      dishes,
      reply: (refs) =>
        refs.map((r) =>
          // dish 1: multi_line also says "you" -> multi_line only; dishes 2 and 3: too_long also says "you" -> too_long
          r === "1"
            ? ITEM(r, { description: "You eat it hot.\nWith bread." })
            : r === "4"
              ? ITEM(r)
              : ITEM(r, { description: `${Array.from({ length: 31 }, () => "you").join(" ")}.` }),
        ),
    });
    expect(props).toMatchObject({
      outcome: "invalid",
      items: 4,
      items_failed: 3,
      failed_checks: { "description.multi_line": 1, "description.too_long": 2 },
    });
    expect(Object.keys(props.failed_checks as object)).toHaveLength(2);
  });

  it("same_as_english next to another failure: the other sets the outcome; same_as_english is not counted as failed", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) =>
        refs.map((r) =>
          r === "1" ? ITEM(r, { native_name: "Pot au feu", lang: "fr" }) : r === "2" ? ITEM(r, { description: "An exotic stew." }) : ITEM(r),
        ),
    });
    expect(props).toMatchObject({
      outcome: "banned_term",
      items: 3,
      items_failed: 1,
      failed_checks: { "native_name.same_as_english": 1, "description.banned_term": 1 },
    });
  });

  it("a same_as_english dish whose description fails counts in items_failed once, with both codes", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) => refs.map((r) => (r === "1" ? ITEM(r, { native_name: "Pot au feu", lang: "fr", description: longText }) : ITEM(r))),
    });
    expect(props).toMatchObject({
      outcome: "invalid",
      items: 3,
      items_failed: 1,
      failed_checks: { "native_name.same_as_english": 1, "description.too_long": 1 },
    });
  });

  it("a part that is not checked adds no code", async () => {
    // dish 1: the catalog has its native name, so a bad generated one is not checked; dish 2: neither name nor tag;
    // dish 3: its version note is its description (AC-03-06), so a bad description is not judged
    const sentenceNote = "Yellow noodles and rice vermicelli in a coconut curry broth with prawns, cockles and tofu puffs.";
    const dishes = [
      dish(1, { canonicalName: "Bibimbap" }),
      dish(2),
      dish(3, { conceptVersionCount: 3, variantLabel: "curry version", versionNote: sentenceNote }),
    ];
    const { props } = await run({
      dishes,
      native: { "T-1/ref": [{ name: BIBIMBAP, lang: "ko", source: "wikidata" }] },
      reply: (refs) =>
        refs.map((r) =>
          r === "1" ? ITEM(r, { native_name: RAMEN_KATA, lang: "ko" }) : r === "3" ? ITEM(r, { description: "An exotic curry you love." }) : ITEM(r),
        ),
    });
    expect(props).toMatchObject({ outcome: "ok", items: 3, items_failed: 0, failed_checks: {} });
  });

  it("only the first answer for a ref is checked; answers for refs not sent add nothing", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) => [
        ...refs.map((r) => ITEM(r)),
        ITEM("2", { description: "An exotic soup." }),
        ITEM("9", { description: "A weird soup." }),
        ITEM("10", { native_name: BIBIMBAP, lang: "ja" }),
      ],
    });
    expect(props).toMatchObject({ outcome: "ok", items: 3, items_failed: 0, failed_checks: {} });
  });

  // #378 (AC-08-29 rewritten 2026-12-29): the counted answer is the one the card shows and the cache stores.
  it("a dish answered first with a banned description and then with a passing one counts the passing one (#378)", async () => {
    const dishes = three();
    const SECOND = "Beef and vegetables simmered slowly in a clear broth.";
    const { props, rows, cache } = await run({
      dishes,
      reply: (refs) => [ITEM("1", { description: "An exotic stew." }), ...refs.map((r) => (r === "1" ? ITEM(r, { description: SECOND }) : ITEM(r)))],
    });
    expect(props).toEqual({
      kind: "enrich",
      latency_ms: 40,
      outcome: "ok",
      cached: false,
      items: 3,
      items_failed: 0,
      failed_checks: {},
    });
    expect(rows[0].outcome).toBe("ok");
    expectNoText(props, dishes, ["An exotic stew.", SECOND]);
    // the card and the cache use the same (second) answer
    const cachedDescriptions = [...cache.rows.values()].map((r) => (r.output as { description: string }).description);
    expect(cachedDescriptions).toContain(SECOND);
    expect(cachedDescriptions).not.toContain("An exotic stew.");
  });

  it("the card for a dish answered banned-then-passing shows the second description, as the log counts (#378)", async () => {
    const dishes = three();
    const SECOND = "Beef and vegetables simmered slowly in a clear broth.";
    const s = eventSetup({
      dishes,
      reply: (refs) => [ITEM("1", { description: "An exotic stew." }), ...refs.map((r) => (r === "1" ? ITEM(r, { description: SECOND }) : ITEM(r)))],
    });
    const out = await buildEnrichment(USER, dishes.map((d) => d.dishId), s.deps);
    expect(out[0].description).toEqual({ text: SECOND, source: "generated" });
    expect(s.events[0].props).toMatchObject({ outcome: "ok", items_failed: 0, failed_checks: {} });
  });

  it("a dish answered twice with two failing descriptions adds only the first answer's code and outcome (#378)", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) => [ITEM("1", { description: longText }), ITEM("1", { description: "A weird soup." }), ...refs.filter((r) => r !== "1").map((r) => ITEM(r))],
    });
    expect(props).toMatchObject({ outcome: "invalid", items: 3, items_failed: 1, failed_checks: { "description.too_long": 1 } });
  });

  it("the counted answer is the first whose description passes, even when its native name fails (#378)", async () => {
    const dishes = three();
    const { props } = await run({
      dishes,
      reply: (refs) => [ITEM("1", { native_name: BIBIMBAP, lang: "ja" }), ITEM("1", { native_name: BIBIMBAP, lang: "ko" }), ...refs.filter((r) => r !== "1").map((r) => ITEM(r))],
    });
    expect(props).toMatchObject({ outcome: "invalid", items: 3, items_failed: 1, failed_checks: { "native_name.script_mismatch": 1 } });
  });

  it("an item for a batch dish served from the cache adds no code, is not counted and does not set the outcome (#378)", async () => {
    const first = eventSetup({ dishes: [dish(1)] });
    await buildEnrichment(USER, ["T-1/ref"], first.deps);
    const dishes = [dish(1), dish(2), dish(3)];
    const second = eventSetup({
      dishes,
      // dish 1 (ref "1") comes from the cache; the model is sent refs 2 and 3 and also answers ref 1 with a banned term
      reply: (refs) => [ITEM("1", { description: "An exotic noodle dish." }), ...refs.map((r) => ITEM(r))],
    });
    for (const [k, v] of first.cache.rows) second.cache.rows.set(k, v);
    const out = await buildEnrichment(USER, dishes.map((d) => d.dishId), second.deps);
    expect(second.events).toHaveLength(1);
    expect(second.rows[0].outcome).toBe("ok");
    expect(second.events[0].props).toMatchObject({ outcome: "ok", cached: false, items: 2, items_failed: 0, failed_checks: {} });
    expect(out[0].description).toEqual({ text: GOOD_DESCRIPTION, source: "generated" });
  });

  it("a sent dish the reply leaves out counts as item.missing; the outcome stays ok", async () => {
    const dishes = three();
    const { props } = await run({ dishes, reply: (refs) => refs.filter((r) => r !== "3").map((r) => ITEM(r)) });
    expect(props).toMatchObject({ outcome: "ok", items: 3, items_failed: 1, failed_checks: { "item.missing": 1 } });
    expect(Object.keys(props.failed_checks as object)).toEqual(["item.missing"]);
  });

  it("an extra item repeating an answered ref does not answer the left-out dish", async () => {
    const dishes = three();
    const { props } = await run({ dishes, reply: () => [ITEM("1"), ITEM("2"), ITEM("1")] });
    expect(props).toMatchObject({ outcome: "ok", items: 3, items_failed: 1, failed_checks: { "item.missing": 1 } });
  });

  it("an item for a ref not sent does not answer the left-out dish", async () => {
    const dishes = three();
    const { props } = await run({ dishes, reply: () => [ITEM("1"), ITEM("2"), ITEM("7")] });
    expect(props).toMatchObject({ outcome: "ok", items: 3, items_failed: 1, failed_checks: { "item.missing": 1 } });
  });

  it("a reply answering none of the sent dishes logs ok with items_failed 3 and item.missing 3", async () => {
    const dishes = three();
    const { props } = await run({ dishes, reply: () => [] });
    expect(props).toMatchObject({ outcome: "ok", items: 3, items_failed: 3, failed_checks: { "item.missing": 3 } });
  });

  it("item.missing does not change the outcome of the answered items", async () => {
    const dishes = three();
    const { props } = await run({ dishes, reply: () => [ITEM("1", { description: "A weird soup." }), ITEM("2")] });
    expect(props).toMatchObject({
      outcome: "banned_term",
      items: 3,
      items_failed: 2,
      failed_checks: { "description.banned_term": 1, "item.missing": 1 },
    });
  });

  it("items counts only the dishes sent to the model, not cached ones", async () => {
    const first = eventSetup({ dishes: [dish(1)] });
    await buildEnrichment(USER, ["T-1/ref"], first.deps);
    const second = eventSetup({ dishes: [dish(1), dish(2), dish(3)] });
    for (const [k, v] of first.cache.rows) second.cache.rows.set(k, v);
    await buildEnrichment(USER, ["T-1/ref", "T-2/ref", "T-3/ref"], second.deps);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].props).toMatchObject({ cached: false, items: 2, items_failed: 0, failed_checks: {} });
  });

  it.each(["timeout", "error", "rate_limited", "invalid"] as const)(
    "a call with no checked reply (%s) logs items, items_failed 0 and failed_checks {}",
    async (failure) => {
      const dishes = three();
      const { props } = await run({ dishes, failure });
      expect(props).toEqual({
        kind: "enrich",
        latency_ms: 40,
        outcome: failure,
        cached: false,
        items: 3,
        items_failed: 0,
        failed_checks: {},
      });
      expectNoText(props, dishes);
    },
  );

  it("passes the unchecked props to the ai dep: items sent, items_failed 0, failed_checks {}", async () => {
    const { deps, ai } = setup({ dishes: three() });
    await buildEnrichment(USER, ["T-1/ref", "T-2/ref", "T-3/ref"], deps);
    expect(ai.mock.calls[0]![2]).toEqual({ items: 3, items_failed: 0, failed_checks: {} });
  });

  it("a cache-hit event carries none of the three props", async () => {
    const first = eventSetup({ dishes: [dish(1), dish(2)] });
    await buildEnrichment(USER, ["T-1/ref", "T-2/ref"], first.deps);
    expect(first.events[0].props).toMatchObject({ cached: false, items: 2 });

    const second = eventSetup({ dishes: [dish(1), dish(2)] });
    for (const [k, v] of first.cache.rows) second.cache.rows.set(k, v);
    await buildEnrichment(USER, ["T-1/ref", "T-2/ref"], second.deps);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].props).toEqual({ kind: "enrich", latency_ms: 0, outcome: "ok", cached: true });
    for (const k of CHECK_KEYS) expect(second.events[0].props).not.toHaveProperty(k);
  });

  it("the ai_calls row carries no event props; ai_call events of other kinds carry none of the three", async () => {
    const s = await run({ dishes: three(), reply: () => [ITEM("1", { description: "A weird soup." })] });
    expect(s.rows[0]).not.toHaveProperty("items");
    expect(s.rows[0]).not.toHaveProperty("items_failed");
    expect(s.rows[0]).not.toHaveProperty("failed_checks");

    const events: Event[] = [];
    const log = withAiCallEvent(async () => {}, async (_u, name, props) => {
      events.push({ name, props: props as Record<string, unknown> });
    });
    for (const kind of ["lookup", "reasons", "recipe", "recipe_revise"] as const) {
      await log({ userId: USER, kind, outcome: "ok", latencyMs: 5, model: "m", tokensIn: null, tokensOut: null, cached: false });
    }
    for (const e of events) for (const k of CHECK_KEYS) expect(e.props).not.toHaveProperty(k);
  });

  it("failed_checks uses only the fixed codes", async () => {
    const CODES = new Set([
      "native_name.missing",
      "native_name.script_mismatch",
      "native_name.same_as_english",
      "description.empty",
      "description.multi_line",
      "description.banned_term",
      "description.sentences",
      "description.too_long",
      "description.not_neutral",
      "item.missing",
    ]);
    const dishes = [dish(1, { canonicalName: "Pot-au-feu" }), dish(2), dish(3), dish(4), dish(5)];
    const { props } = await run({
      dishes,
      reply: () => [
        ITEM("1", { native_name: "Pot au feu", lang: "fr", description: "" }),
        ITEM("2", { native_name: BIBIMBAP, lang: "ja", description: "A weird soup." }),
        ITEM("3", { native_name: PAD_THAI, lang: null, description: "Noodles you eat." }),
        ITEM("4", { description: "Rice.\nBeans." }),
      ],
    });
    const codes = Object.keys(props.failed_checks as object);
    expect(codes.length).toBeGreaterThan(0);
    for (const c of codes) expect(CODES.has(c)).toBe(true);
    for (const v of Object.values(props.failed_checks as object)) expect(v).toBeGreaterThan(0);
    expect(props).toMatchObject({ outcome: "banned_term", items: 5, items_failed: 5 });
  });
});

// AC-08-29 "Unchanged": the instructions and the per-dish cache keys (AC-08-06). Pinned here so the check-count
// change cannot reset the shared cache (owner: spend).
describe("instructions and cache keys unchanged (AC-08-29)", () => {
  it("ENRICH_INSTRUCTIONS keeps its text", async () => {
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(ENRICH_INSTRUCTIONS).digest("hex")).toBe("0eabab91e2a6bdcce4631de2288a470a51f451cd02d0314a4e657c40aa1f6393");
  });

  it("a dish's cache key is unchanged", async () => {
    const { deps, cache } = setup({ dishes: [dish(1, { canonicalName: "Pad thai" })], answer: answering(() => ({ native_name: PAD_THAI, lang: "th", description: GOOD_DESCRIPTION })) });
    await buildEnrichment(USER, ["T-1/ref"], deps);
    expect(cache.writes.map((w) => w.keyHash)).toEqual(["22ed41c2f266685e9c1972bf80d1365a92b235bf8cd4291d1ba33a40fb77637e"]);
  });
});
