/**
 * Band-and-rank annotation on the server (owner decision 2026-12-20, feature 11, AC-11-34). The rater sees the study
 * dishes eligible under their own rules (getEligibleDishes, surface "study") in their own seeded order, marks the
 * ones they have not eaten once, then answers one dimension at a time over the eaten dishes. Each dimension saves
 * the raw answers with the derived score; the session resumes at the first unfinished dimension; no catalog (LLM)
 * value reaches the screen.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { FLAVOUR_DIMENSIONS, type Dish } from "../../engine/types";
import { BAND_RANK_DIMENSIONS, BAND_RANK_METHOD } from "../../features/study/annotation/band-rank";
import { annotationOrder } from "../../features/study/annotation/order";
import { RUBRIC_VERSION } from "../../features/study/annotation/rubric";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { placeIndex } from "../places/places";
import {
  loadBandRankState,
  parseDimensionInput,
  saveBandRankDimension,
  saveBandRankEaten,
  type BandRankDeps,
  type SavedDimension,
} from "./band-rank";
import { studyEligibilityDeps } from "./eligibility-deps";
import type { StudyProfile, StudyProfileStore } from "./profile";

const STUDY = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";
/** A catalog value no screen may show: every flavour dimension of every test dish carries it. */
const LLM_VALUE = 0.37;

const SET = Array.from({ length: 6 }, (_, i) => ({ dishId: `A-${i}`, description: `Neutral description ${i}.` }));
const ORDER = annotationOrder(STUDY, SET.map((s) => s.dishId));

function catalog(): Dish[] {
  const flavour = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, LLM_VALUE])) as Dish["flavour"];
  return [
    ...SET.map((s, i) =>
      makeDish({
        dishId: s.dishId,
        canonicalName: `Annotated ${i}`,
        variantLabel: i === 0 ? "with syrup" : null,
        countryCode: "JP",
        mealRole: i % 2 ? "dessert" : "main",
        flavour,
      }),
    ),
    makeDish({ dishId: "OTHER-1", canonicalName: "Not in the set", countryCode: "NL", flavour }),
  ];
}

function profile(patch: Partial<StudyProfile> = {}): StudyProfile {
  return {
    consentAt: "2026-12-19T09:50:00.000Z",
    onboardingStep: 4,
    homes: ["JP"],
    favourites: [],
    rules: [],
    skipTerms: [],
    heat: "extra_hot",
    numbing: "bring_the_tingle",
    onboardingDoneAt: "2026-12-19T09:55:00.000Z",
    sample: null,
    sampleSeed: null,
    completedAt: null,
    ...patch,
  };
}

function setup(dishes: Dish[] = catalog(), initial: StudyProfile | null = profile()) {
  const eaten = new Map<string, boolean>();
  const answers = new Map<string, Omit<SavedDimension, "dimension">>();
  const profiles: StudyProfileStore = {
    async read(id) {
      return id === STUDY ? initial : null;
    },
    async save() {},
    async markCompleted() {
      return false;
    },
  };
  const events = {
    async lastEvent() {
      return null;
    },
    async insert() {},
  };
  const snapshot = (): CatalogSnapshot => ({
    engineVersion: "test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  });
  const deps: BandRankDeps = {
    profiles,
    store: {
      async listDishes() {
        return [...eaten].map(([dishId, e]) => ({ dishId, eaten: e }));
      },
      async saveDishes(_id, rows, method) {
        expect(method).toBe(BAND_RANK_METHOD);
        for (const r of rows) eaten.set(r.dishId, r.eaten);
      },
      async listDoneDimensions() {
        return [...answers.keys()];
      },
      async saveDimension(_id, { dimension, ...rest }) {
        answers.set(dimension, rest);
      },
    },
    eligibility: studyEligibilityDeps(STUDY, profiles, async () => snapshot(), events),
    places: async () =>
      placeIndex([{ iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] }]),
    set: SET,
  };
  return { deps, eaten, answers };
}

const view = (id: string) => {
  const i = Number(id.slice(2));
  return {
    dishId: id,
    name: `Annotated ${i}`,
    variantLabel: i === 0 ? "with syrup" : null,
    place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
    description: `Neutral description ${i}.`,
  };
};

describe("loadBandRankState", () => {
  it("sends a rater who has not answered the questions back to them", async () => {
    const { deps } = setup(catalog(), profile({ onboardingDoneAt: null }));
    expect(await loadBandRankState(deps, STUDY)).toEqual({ status: "onboarding" });
  });

  it("starts with every study dish, in the rater's own order, to mark the ones not eaten", async () => {
    const { deps } = setup();
    expect(await loadBandRankState(deps, STUDY)).toEqual({ status: "eaten", dishes: ORDER.map(view) });
  });

  it("never carries a catalog (LLM) value to the screen", async () => {
    const { deps } = setup();
    const json = JSON.stringify(await loadBandRankState(deps, STUDY));
    expect(json).not.toContain(String(LLM_VALUE));
    expect(json).not.toMatch(/flavour|sweet|salty/);
  });

  it("shows only study dishes the rater's rules allow (07), and never a dish outside the set", async () => {
    const dishes = catalog().map((d) =>
      d.dishId === "A-1" ? { ...d, dietary: { ...d.dietary, vegan: "unknown" as const } } : d,
    );
    const { deps } = setup(dishes, profile({ rules: ["vegan"] }));
    const state = await loadBandRankState(deps, STUDY);
    expect(state.status === "eaten" && state.dishes.map((d) => d.dishId)).toEqual(ORDER.filter((id) => id !== "A-1"));
  });
});

describe("saveBandRankEaten", () => {
  it("saves eaten or not for every shown dish once, then shows the first dimension with only the eaten dishes", async () => {
    const { deps, eaten } = setup();
    const state = await saveBandRankEaten(deps, STUDY, { notEaten: [ORDER[1], ORDER[4]] });
    expect(Object.fromEntries(eaten)).toEqual(Object.fromEntries(ORDER.map((id, i) => [id, i !== 1 && i !== 4])));
    expect(state).toEqual({
      status: "dimension",
      index: 1,
      total: 17,
      dimension: BAND_RANK_DIMENSIONS[0],
      dishes: ORDER.filter((_, i) => i !== 1 && i !== 4).map(view),
    });
  });

  it("is answered once: a second answer changes nothing", async () => {
    const { deps, eaten } = setup();
    await saveBandRankEaten(deps, STUDY, { notEaten: [] });
    await saveBandRankEaten(deps, STUDY, { notEaten: [ORDER[0]] });
    expect(eaten.get(ORDER[0])).toBe(true);
  });

  it("ends the study at once when the rater has eaten none of the dishes", async () => {
    const { deps } = setup();
    expect(await saveBandRankEaten(deps, STUDY, { notEaten: ORDER })).toEqual({ status: "done", eaten: 0 });
  });

  it("refuses a dish the rater is not shown", async () => {
    const { deps, eaten } = setup();
    await expect(saveBandRankEaten(deps, STUDY, { notEaten: ["OTHER-1"] })).rejects.toThrow(/not shown/);
    await expect(saveBandRankEaten(deps, STUDY, { notEaten: "A-1" })).rejects.toThrow(/invalid/);
    expect(eaten.size).toBe(0);
  });
});

describe("saveBandRankDimension", () => {
  async function started() {
    const s = setup();
    await saveBandRankEaten(s.deps, STUDY, { notEaten: [ORDER[5]] });
    return s;
  }

  it("saves the raw answers with the derived score, method and rubric version, then the next dimension", async () => {
    const { deps, answers } = await started();
    const [a, b, c, d] = ORDER;
    const next = await saveBandRankDimension(deps, STUDY, {
      dimension: "sweet",
      answers: [
        { dishId: a, band: "strong", position: 0, bandSize: 3 },
        { dishId: b, band: "strong", position: 1, bandSize: 3 },
        { dishId: c, band: "strong", position: 2, bandSize: 3 },
        { dishId: d, band: "none", position: null, bandSize: null },
      ],
      sure: 2,
      note: "  Hard to tell for the soup. ",
    });
    expect(answers.get("sweet")).toEqual({
      answers: [
        { dishId: a, band: "strong", position: 0, bandSize: 3, category: null, score: 9 },
        { dishId: b, band: "strong", position: 1, bandSize: 3, category: null, score: 8 },
        { dishId: c, band: "strong", position: 2, bandSize: 3, category: null, score: 7 },
        { dishId: d, band: "none", position: null, bandSize: null, category: null, score: 0 },
      ],
      sure: 2,
      note: "Hard to tell for the soup.",
      method: BAND_RANK_METHOD,
      rubricVersion: RUBRIC_VERSION,
    });
    expect(next).toMatchObject({ status: "dimension", index: 2, dimension: BAND_RANK_DIMENSIONS[1] });
  });

  it("saves a dimension where every dish is can't judge as done, with no answers", async () => {
    const { deps, answers } = await started();
    const next = await saveBandRankDimension(deps, STUDY, { dimension: "sweet", answers: [], sure: null });
    expect(answers.get("sweet")?.answers).toEqual([]);
    expect(next).toMatchObject({ index: 2 });
  });

  it("saves serving temperature as categories, and the study is done after the last dimension", async () => {
    const { deps, answers } = await started();
    for (const dim of BAND_RANK_DIMENSIONS.slice(0, -1)) {
      await saveBandRankDimension(deps, STUDY, { dimension: dim, answers: [], sure: null });
    }
    const resumed = await loadBandRankState(deps, STUDY);
    expect(resumed).toMatchObject({ status: "dimension", index: 17, dimension: "serving_temperature" });
    const done = await saveBandRankDimension(deps, STUDY, {
      dimension: "serving_temperature",
      answers: [{ dishId: ORDER[0], category: 4 }],
      sure: 3,
      note: "",
    });
    expect(answers.get("serving_temperature")).toMatchObject({
      answers: [{ dishId: ORDER[0], band: null, position: null, bandSize: null, category: 4, score: null }],
      sure: 3,
      note: null,
    });
    expect(done).toEqual({ status: "done", eaten: 5 });
  });

  it("resumes at the first unfinished dimension", async () => {
    const { deps } = await started();
    await saveBandRankDimension(deps, STUDY, { dimension: BAND_RANK_DIMENSIONS[0], answers: [], sure: null });
    await saveBandRankDimension(deps, STUDY, { dimension: BAND_RANK_DIMENSIONS[2], answers: [], sure: null });
    expect(await loadBandRankState(deps, STUDY)).toMatchObject({ index: 2, dimension: BAND_RANK_DIMENSIONS[1] });
  });

  it("refuses a dish the rater has not eaten or is not shown", async () => {
    const { deps, answers } = await started();
    for (const dishId of [ORDER[5], "OTHER-1"]) {
      await expect(
        saveBandRankDimension(deps, STUDY, { dimension: "sweet", answers: [{ dishId, band: "none" }], sure: 1 }),
      ).rejects.toThrow(/not eaten/);
    }
    expect(answers.size).toBe(0);
  });

  it("refuses a dimension before the eaten screen is answered", async () => {
    const { deps } = setup();
    await expect(saveBandRankDimension(deps, STUDY, { dimension: "sweet", answers: [], sure: null })).rejects.toThrow(/eaten/);
  });
});

describe("parseDimensionInput", () => {
  const band = (patch: Record<string, unknown>) => ({ dishId: "A-0", band: "clear", position: 0, bandSize: 1, ...patch });
  it.each([
    ["answers without how sure", { dimension: "sweet", answers: [band({})] }],
    ["how sure outside 1-3", { dimension: "sweet", answers: [band({})], sure: 4 }],
    ["a note over 500 characters", { dimension: "sweet", answers: [band({})], sure: 2, note: "x".repeat(501) }],
    ["a note that is not text", { dimension: "sweet", answers: [band({})], sure: 2, note: 5 }],
    ["an unknown dimension", { dimension: "numbing", answers: [] }],
    ["an unknown band", { dimension: "sweet", answers: [band({ band: "huge" })] }],
    ["a position in a flat band", { dimension: "sweet", answers: [band({ band: "none" })] }],
    ["a band size that does not match the answers", { dimension: "sweet", answers: [band({ bandSize: 2 })] }],
    [
      "two dishes at the same position",
      { dimension: "sweet", answers: [band({ bandSize: 2 }), band({ dishId: "A-1", bandSize: 2 })] },
    ],
    ["the same dish twice", { dimension: "sweet", answers: [band({ band: "none", position: null, bandSize: null }), band({})] }],
    ["a category on a flavour dimension", { dimension: "sweet", answers: [{ dishId: "A-0", category: 2 }] }],
    ["a band on serving temperature", { dimension: "serving_temperature", answers: [band({})] }],
    ["a category outside the 5", { dimension: "serving_temperature", answers: [{ dishId: "A-0", category: 5 }] }],
    ["answers that are not a list", { dimension: "sweet", answers: {} }],
  ])("refuses %s", (_name, raw) => {
    expect(() => parseDimensionInput(raw)).toThrow(/invalid annotation/);
  });
});
