/**
 * Issue #95 (AC-11-34): annotation mode of the study. The rater sees the annotation dishes that are eligible under
 * their own rules (getEligibleDishes, surface "study"), one at a time in their own seeded order, with name, variant,
 * place and a neutral description, and never a catalog (LLM) value. Each dish saves its 0-10 values, serving
 * temperature, how sure and note, or "I haven't eaten this"; the session resumes at the first unsaved dish.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { FLAVOUR_DIMENSIONS, type Dish } from "../../engine/types";
import { annotationOrder } from "../../features/study/annotation/order";
import { RUBRIC_VERSION } from "../../features/study/annotation/rubric";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { placeIndex } from "../places/places";
import {
  loadAnnotationState,
  parseAnnotationInput,
  saveAnnotation,
  type AnnotationDeps,
  type AnnotationDishRow,
  type AnnotationValue,
} from "./annotation";
import { studyEligibilityDeps } from "./eligibility-deps";
import type { StudyProfile, StudyProfileStore } from "./profile";

const STUDY = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";
/** A catalog value no screen may show: every flavour dimension of every test dish carries it. */
const LLM_VALUE = 0.37;

const SET = Array.from({ length: 6 }, (_, i) => ({ dishId: `A-${i}`, description: `Neutral description ${i}.` }));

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
  const saved = new Map<string, { row: AnnotationDishRow; values: readonly AnnotationValue[]; rubricVersion: string }>();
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
  const deps: AnnotationDeps = {
    profiles,
    annotations: {
      async listDishes() {
        return [...saved.values()].map((s) => s.row);
      },
      async saveDish(_id, row, values, rubricVersion) {
        saved.set(row.dishId, { row, values, rubricVersion });
      },
    },
    eligibility: studyEligibilityDeps(STUDY, profiles, async () => snapshot(), events),
    places: async () =>
      placeIndex([{ iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] }]),
    set: SET,
  };
  return { deps, saved };
}

const answer = (dishId: string, patch: Record<string, unknown> = {}) => ({
  dishId,
  eaten: true,
  values: { sweet: 7, salty: 0, bitter: 10 },
  servingTemperature: 4,
  sure: 2,
  note: "Had it in Osaka.",
  ...patch,
});

describe("loadAnnotationState (AC-11-34)", () => {
  it("sends a rater who has not answered the questions back to them (their rules decide what is eligible)", async () => {
    const { deps } = setup(catalog(), profile({ onboardingDoneAt: null }));
    expect(await loadAnnotationState(deps, STUDY)).toEqual({ status: "onboarding" });
  });

  it("shows the first dish of the rater's own order: name, variant, place and the neutral description", async () => {
    const { deps } = setup();
    const state = await loadAnnotationState(deps, STUDY);
    const first = annotationOrder(STUDY, SET.map((s) => s.dishId))[0];
    const i = Number(first.slice(2));
    expect(state).toEqual({
      status: "annotating",
      position: 1,
      total: 6,
      dish: {
        dishId: first,
        name: `Annotated ${i}`,
        variantLabel: i === 0 ? "with syrup" : null,
        place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
        description: `Neutral description ${i}.`,
      },
    });
  });

  it("never carries a catalog (LLM) value to the screen", async () => {
    const { deps } = setup();
    const state = await loadAnnotationState(deps, STUDY);
    expect(JSON.stringify(state)).not.toContain(String(LLM_VALUE));
    expect(JSON.stringify(state)).not.toMatch(/flavour|sweet|salty/);
  });

  it("shows only annotation dishes the rater's rules allow (07); others drop out of the count", async () => {
    const dishes = catalog().map((d) => (d.dishId === "A-1" || d.dishId === "A-2" ? { ...d, dietary: { ...d.dietary, vegan: "unknown" as const } } : d));
    const { deps, saved } = setup(dishes, profile({ rules: ["vegan"] }));
    const seen: string[] = [];
    for (;;) {
      const state = await loadAnnotationState(deps, STUDY);
      if (state.status !== "annotating") {
        expect(state).toEqual({ status: "done", total: 4 });
        break;
      }
      expect(state.total).toBe(4);
      seen.push(state.dish.dishId);
      await saveAnnotation(deps, STUDY, { dishId: state.dish.dishId, eaten: false });
    }
    expect(seen.sort()).toEqual(["A-0", "A-3", "A-4", "A-5"]);
    expect(saved.has("A-1")).toBe(false);
  });

  it("never shows a catalog dish outside the annotation set, nor a set dish missing from the catalog", async () => {
    const { deps } = setup(catalog().filter((d) => d.dishId !== "A-5"));
    const state = await loadAnnotationState(deps, STUDY);
    expect(state).toMatchObject({ status: "annotating", total: 5 });
  });
});

describe("saveAnnotation (AC-11-34)", () => {
  it("saves the 0-10 values, serving temperature, how sure and note with the rubric version, then shows the next dish", async () => {
    const { deps, saved } = setup();
    const order = annotationOrder(STUDY, SET.map((s) => s.dishId));

    const next = await saveAnnotation(deps, STUDY, answer(order[0]));

    expect(saved.get(order[0])).toEqual({
      row: { dishId: order[0], eaten: true, sure: 2, note: "Had it in Osaka." },
      values: [
        { dimension: "sweet", value: 7 },
        { dimension: "salty", value: 0 },
        { dimension: "bitter", value: 10 },
        { dimension: "serving_temperature", value: 4 },
      ],
      rubricVersion: RUBRIC_VERSION,
    });
    expect(next).toMatchObject({ status: "annotating", position: 2, dish: { dishId: order[1] } });
  });

  it("\"I haven't eaten this\" saves the dish with no values, and the session resumes at the next one", async () => {
    const { deps, saved } = setup();
    const order = annotationOrder(STUDY, SET.map((s) => s.dishId));
    await saveAnnotation(deps, STUDY, { dishId: order[0], eaten: false });

    expect(saved.get(order[0])).toEqual({
      row: { dishId: order[0], eaten: false, sure: null, note: null },
      values: [],
      rubricVersion: RUBRIC_VERSION,
    });
    expect(await loadAnnotationState(deps, STUDY)).toMatchObject({ position: 2, dish: { dishId: order[1] } });
  });

  it("an empty note is no note, and a dimension left unset is not saved (can't judge)", async () => {
    const { deps, saved } = setup();
    const order = annotationOrder(STUDY, SET.map((s) => s.dishId));
    await saveAnnotation(deps, STUDY, answer(order[0], { values: {}, servingTemperature: null, note: "  " }));
    expect(saved.get(order[0])).toMatchObject({ row: { note: null }, values: [] });
  });

  it("refuses a dish the rater is not shown", async () => {
    const dishes = catalog().map((d) => (d.dishId === "A-1" ? { ...d, dietary: { ...d.dietary, vegan: "unknown" as const } } : d));
    const { deps, saved } = setup(dishes, profile({ rules: ["vegan"] }));
    await expect(saveAnnotation(deps, STUDY, answer("A-1"))).rejects.toThrow(/not shown/);
    await expect(saveAnnotation(deps, STUDY, answer("OTHER-1"))).rejects.toThrow(/not shown/);
    expect(saved.size).toBe(0);
  });
});

describe("parseAnnotationInput", () => {
  it.each([
    ["a value above 10", { values: { sweet: 11 } }],
    ["a value below 0", { values: { sweet: -1 } }],
    ["a fractional value", { values: { sweet: 2.5 } }],
    ["an unknown dimension", { values: { numbing: 3 } }],
    ["serving temperature on the 0-10 scale", { values: { serving_temp: 3 } }],
    ["a serving temperature outside the 5 categories", { servingTemperature: 5 }],
    ["no how sure", { sure: null }],
    ["how sure outside 1-3", { sure: 4 }],
    ["a note over 500 characters", { note: "x".repeat(501) }],
  ])("refuses %s", (_name, patch) => {
    expect(() => parseAnnotationInput(answer("A-0", patch))).toThrow(/invalid annotation/);
  });

  it("refuses values on a dish the rater has not eaten", () => {
    expect(() => parseAnnotationInput({ dishId: "A-0", eaten: false, values: { sweet: 3 } })).toThrow(
      /invalid annotation/,
    );
  });
});
