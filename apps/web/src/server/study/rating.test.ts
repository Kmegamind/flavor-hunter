/**
 * Issue #78 (AC-11-31, AC-11-32): the rating step. One dish at a time from the stored sample; "Loved it / It was
 * fine / Not for me", or "Haven't had it" then "Would you try it?"; every answer saved on tap; progress "{n} of 30";
 * the session resumes where it stopped; study_rating per answer and study_completed once.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { Dish } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { AppEventRow } from "../events/log-event";
import { placeIndex } from "../places/places";
import type { StudyProfile, StudyProfileStore } from "./profile";
import { loadRatingState, saveStudyRating, type RatingDeps, type StudyRatingRow } from "./rating";
import { studyEligibilityDeps } from "./eligibility-deps";

const STUDY = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";
const NOW = new Date("2026-12-19T10:00:00.000Z");

function catalog(): Dish[] {
  return Array.from({ length: 60 }, (_, i) =>
    makeDish({ dishId: `D-${i}`, canonicalName: `Dish ${i}`, countryCode: i < 20 ? "JP" : "NL", region: "R" }),
  );
}

function profile(patch: Partial<StudyProfile> = {}): StudyProfile {
  return {
    consentAt: "2026-12-19T09:50:00.000Z",
    onboardingStep: 4,
    homes: ["JP"],
    favourites: ["D-0"],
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
  let row = initial;
  const ratings = new Map<string, StudyRatingRow>();
  const events: AppEventRow[] = [];
  let snapshotDishes = dishes;
  const profiles: StudyProfileStore = {
    async read(id) {
      return id === STUDY ? row : null;
    },
    async save(_id, patch) {
      row = { ...(row ?? profile()), ...patch };
    },
    async markCompleted() {
      if (!row || row.completedAt) return false;
      row = { ...row, completedAt: NOW.toISOString() };
      return true;
    },
  };
  const eventStore = {
    async lastEvent() {
      return null;
    },
    async insert(r: AppEventRow) {
      events.push(r);
    },
  };
  const snapshot = (): CatalogSnapshot => ({
    engineVersion: "test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes: snapshotDishes,
    dishById: new Map(snapshotDishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  });
  const deps: RatingDeps = {
    profiles,
    ratings: {
      async list() {
        return [...ratings.values()];
      },
      async upsert(_id, r) {
        ratings.set(r.dishId, r);
      },
    },
    eligibility: studyEligibilityDeps(STUDY, profiles, async () => snapshot(), eventStore),
    knownness: async () => new Map([["D-30", 100]]),
    places: async () =>
      placeIndex([
        { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
        { iso2: "NL", display_name: "Netherlands", flag_emoji: null, alt_names: [] },
      ]),
    events: eventStore,
    now: () => NOW,
    seed: () => 77,
    eventDeps: { now: () => NOW, newId: () => "00000000-0000-4000-b000-000000000001", appVersion: "0.1.0" },
  };
  return {
    deps,
    ratings,
    events,
    profile: () => row,
    setCatalog: (d: Dish[]) => {
      snapshotDishes = d;
    },
  };
}

const named = (events: AppEventRow[], name: string) => events.filter((e) => e.event_name === name);

describe("loadRatingState", () => {
  it("sends a rater who has not finished the onboarding questions back to them", async () => {
    const { deps } = setup(catalog(), profile({ onboardingDoneAt: null }));
    expect(await loadRatingState(deps, STUDY)).toEqual({ status: "onboarding" });
  });

  it("draws the sample once, stores it with its seed, and shows dish 1 of 30 (AC-11-31, AC-11-32)", async () => {
    const t = setup();
    const state = await loadRatingState(t.deps, STUDY);

    expect(state).toMatchObject({ status: "rating", position: 1, total: 30, haveNotHad: false });
    expect(t.profile()?.sampleSeed).toBe(77);
    expect(t.profile()?.sample).toHaveLength(30);
    expect(t.profile()?.sample?.map((e) => e.dishId)).not.toContain("D-0");
    if (state.status !== "rating") throw new Error("expected rating");
    expect(state.dish.dishId).toBe(t.profile()!.sample![0].dishId);

    const again = await loadRatingState(t.deps, STUDY);
    expect(again).toEqual(state);
    expect(t.profile()?.sampleSeed).toBe(77);
  });

  it("shows the dish's name and its place from the places table", async () => {
    const t = setup();
    const state = await loadRatingState(t.deps, STUDY);
    if (state.status !== "rating") throw new Error("expected rating");
    const n = Number(state.dish.dishId.slice(2));
    expect(state.dish.name).toBe(`Dish ${n}`);
    expect(state.dish.place?.displayName).toBe(n < 20 ? "Japan" : "Netherlands");
  });

  it("never shows a sampled dish that is no longer eligible, e.g. after a catalog relabel (07)", async () => {
    const t = setup(catalog(), profile({ rules: ["vegan"] }));
    const first = await loadRatingState(t.deps, STUDY);
    if (first.status !== "rating") throw new Error("expected rating");
    const relabelled = first.dish.dishId;
    t.setCatalog(catalog().map((d) => (d.dishId === relabelled ? { ...d, dietary: { ...d.dietary, vegan: "unknown" } } : d)));

    const state = await loadRatingState(t.deps, STUDY);

    expect(state).toMatchObject({ status: "rating", position: 1, total: 29 });
    if (state.status === "rating") expect(state.dish.dishId).not.toBe(relabelled);
  });
});

describe("saveStudyRating (AC-11-32)", () => {
  it("saves a rating on tap, logs study_rating and moves to the next dish", async () => {
    const t = setup();
    const first = await loadRatingState(t.deps, STUDY);
    if (first.status !== "rating") throw new Error("expected rating");

    const next = await saveStudyRating(t.deps, STUDY, { dishId: first.dish.dishId, eaten: true, rating: "loved" });

    expect(t.ratings.get(first.dish.dishId)).toEqual({ dishId: first.dish.dishId, eaten: true, rating: "loved", wouldTry: null });
    expect(next).toMatchObject({ status: "rating", position: 2, total: 30 });
    expect(named(t.events, "study_rating").map((e) => e.props)).toEqual([
      { study_id: STUDY, dish_id: first.dish.dishId, eaten: true, rating: "loved", would_try: null },
    ]);
  });

  it("Haven't had it saves at once, then asks Would you try it?, also after a reload", async () => {
    const t = setup();
    const first = await loadRatingState(t.deps, STUDY);
    if (first.status !== "rating") throw new Error("expected rating");
    const dishId = first.dish.dishId;

    const asked = await saveStudyRating(t.deps, STUDY, { dishId, eaten: false, wouldTry: null });
    expect(asked).toMatchObject({ status: "rating", position: 1, haveNotHad: true, dish: { dishId } });
    expect(await loadRatingState(t.deps, STUDY)).toEqual(asked);
    expect(named(t.events, "study_rating")).toHaveLength(0);

    const next = await saveStudyRating(t.deps, STUDY, { dishId, eaten: false, wouldTry: "maybe" });
    expect(next).toMatchObject({ status: "rating", position: 2, haveNotHad: false });
    expect(t.ratings.get(dishId)).toEqual({ dishId, eaten: false, rating: null, wouldTry: "maybe" });
    expect(named(t.events, "study_rating").map((e) => e.props)).toEqual([
      { study_id: STUDY, dish_id: dishId, eaten: false, rating: null, would_try: "maybe" },
    ]);
  });

  it("resumes where the rater stopped", async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) {
      const s = await loadRatingState(t.deps, STUDY);
      if (s.status !== "rating") throw new Error("expected rating");
      await saveStudyRating(t.deps, STUDY, { dishId: s.dish.dishId, eaten: true, rating: "fine" });
    }
    const resumed = await loadRatingState(t.deps, STUDY);
    expect(resumed).toMatchObject({ status: "rating", position: 6, total: 30 });
    if (resumed.status === "rating") expect(resumed.dish.dishId).toBe(t.profile()!.sample![5].dishId);
  });

  it("after the last dish: done, and study_completed logged once with n_rated and duration_ms", async () => {
    const t = setup();
    for (;;) {
      const s = await loadRatingState(t.deps, STUDY);
      if (s.status !== "rating") break;
      await saveStudyRating(t.deps, STUDY, { dishId: s.dish.dishId, eaten: true, rating: "not_for_me" });
    }
    expect(await loadRatingState(t.deps, STUDY)).toEqual({ status: "done", total: 30 });
    expect(named(t.events, "study_rating")).toHaveLength(30);
    expect(named(t.events, "study_completed").map((e) => e.props)).toEqual([
      { study_id: STUDY, n_rated: 30, duration_ms: 10 * 60 * 1000 },
    ]);
  });

  it.each([
    ["a dish outside the rater's sample", { dishId: "D-0", eaten: true, rating: "loved" }],
    ["an unknown rating", { dishId: "SAMPLED", eaten: true, rating: "meh" }],
    ["a rating and a would-try together", { dishId: "SAMPLED", eaten: true, rating: "fine", wouldTry: "yes" }],
    ["an unknown would-try", { dishId: "SAMPLED", eaten: false, wouldTry: "sure" }],
    ["no dish", { eaten: true, rating: "fine" }],
  ])("refuses %s and saves nothing", async (_what, raw) => {
    const t = setup();
    const s = await loadRatingState(t.deps, STUDY);
    if (s.status !== "rating") throw new Error("expected rating");
    const given = (raw as { dishId?: string }).dishId;
    const input = { ...raw, dishId: given === "SAMPLED" ? s.dish.dishId : given };
    await expect(saveStudyRating(t.deps, STUDY, input)).rejects.toThrow(/invalid study rating/);
    expect(t.ratings.size).toBe(0);
  });
});
