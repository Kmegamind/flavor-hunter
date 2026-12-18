/**
 * Issue #54: the onboarding flow on the server: resume where the user left off (AC-01-03), save each step on its
 * own, Back (AC-01-02), the completion guard (AC-01-04) and the events onboarding_started,
 * onboarding_step_completed and onboarding_failed (feature 01 analytics). The Supabase half of the store is the
 * repository from issue #32, tested in tests/db/onboarding-repo.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { DEFAULT_ANSWERS } from "../../features/onboarding/flow/answers";
import type { AppEventRow } from "../events/log-event";
import {
  finishOnboarding,
  goBack,
  loadOnboarding,
  parseStepInput,
  recordOnboardingStarted,
  saveStep,
  type OnboardingEventStore,
  type OnboardingStore,
} from "./flow";
import { OnboardingInputError } from "../repos/onboarding";

const USER = "11111111-1111-4111-8111-111111111111";

function fakeStore(overrides: Partial<OnboardingStore> = {}) {
  const state = {
    profile: { displayName: null as string | null, step: 1, completedAt: null as string | null },
    homes: [] as string[],
    favourites: [] as ({ dishId: string } | { customDishId: string })[],
    rules: [] as string[],
    skipTerms: [] as string[],
    heat: null as { heat: string; numbing: string } | null,
  };
  const store: OnboardingStore = {
    readProfile: async () => ({ ...state.profile }),
    setStep: async (_u, step) => void (state.profile.step = step),
    setDisplayName: async (_u, name) => void (state.profile.displayName = name),
    complete: async () => void (state.profile.completedAt = "2026-12-18T10:00:00.000Z"),
    getHomes: async () => [...state.homes],
    saveHomes: async (_u, homes) => void (state.homes = [...homes]),
    getFavourites: async () => [...state.favourites],
    saveFavourites: async (_u, favs) => void (state.favourites = [...favs]),
    getRules: async () => [...state.rules] as never,
    saveRules: async (_u, rules) => void (state.rules = [...rules]),
    getSkipTerms: async () => [...state.skipTerms],
    saveSkipTerms: async (_u, terms) => {
      state.skipTerms = terms.map((t) => t.trim().toLowerCase());
      return state.skipTerms;
    },
    getHeat: async () => (state.heat ? { ...state.heat, heatChangedAt: null } : null) as never,
    saveHeat: async (_u, setting) => void (state.heat = { ...setting }),
    ...overrides,
  };
  return { store, state };
}

function fakeEvents(latest: string | null = null) {
  const rows: AppEventRow[] = [];
  const events: OnboardingEventStore = {
    lastEvent: async () => null,
    insert: async (row) => void rows.push(row),
    latestNamed: async () => latest,
  };
  return { events, rows };
}

describe("parseStepInput (input from the browser is untrusted)", () => {
  it("accepts each step's answers", () => {
    expect(parseStepInput({ step: 1, displayName: "Mei", homes: ["TW"] })).toEqual({
      step: 1,
      displayName: "Mei",
      homes: ["TW"],
    });
    expect(parseStepInput({ step: 2, favourites: [{ dishId: "EA-JP-044/ref" }] })).toEqual({
      step: 2,
      favourites: [{ dishId: "EA-JP-044/ref" }],
    });
    expect(parseStepInput({ step: 3, rules: ["vegan"], skipTerms: ["cilantro"] })).toEqual({
      step: 3,
      rules: ["vegan"],
      skipTerms: ["cilantro"],
    });
    expect(parseStepInput({ step: 4, heat: "mild", numbing: "a_little" })).toEqual({
      step: 4,
      heat: "mild",
      numbing: "a_little",
    });
  });

  it("trims the first name and reads an empty one as no name (AC-01-08)", () => {
    expect(parseStepInput({ step: 1, displayName: "  ", homes: [] })).toEqual({ step: 1, displayName: null, homes: [] });
  });

  it.each([
    ["not an object", "hello"],
    ["unknown step", { step: 5 }],
    ["homes not a list", { step: 1, displayName: null, homes: "TW" }],
    ["name too long", { step: 1, displayName: "x".repeat(81), homes: [] }],
    ["four favourites", { step: 2, favourites: Array.from({ length: 4 }, (_, i) => ({ dishId: `D-${i}` })) }],
    ["favourite without an id", { step: 2, favourites: [{}] }],
    ["unknown rule", { step: 3, rules: ["no_raw_fish"], skipTerms: [] }],
    ["skip term not text", { step: 3, rules: [], skipTerms: [3] }],
    ["unknown heat", { step: 4, heat: "volcanic", numbing: "a_little" }],
    ["unknown numbing", { step: 4, heat: "mild", numbing: "lots" }],
  ])("refuses %s", (_what, raw) => {
    expect(() => parseStepInput(raw)).toThrow(OnboardingInputError);
  });
});

describe("loadOnboarding (AC-01-03)", () => {
  it("resumes at the stored step with every saved answer", async () => {
    const { store, state } = fakeStore();
    state.profile = { displayName: "Mei", step: 3, completedAt: null };
    state.homes = ["TW"];
    state.favourites = [{ dishId: "EA-JP-044/ref" }];
    state.rules = ["halal"];
    state.skipTerms = ["cilantro"];
    state.heat = { heat: "hot", numbing: "no_numbing" };
    expect(await loadOnboarding(store, USER)).toEqual({
      completed: false,
      step: 3,
      answers: {
        displayName: "Mei",
        homes: ["TW"],
        favourites: [{ dishId: "EA-JP-044/ref" }],
        rules: ["halal"],
        skipTerms: ["cilantro"],
        heat: "hot",
        numbing: "no_numbing",
      },
    });
  });

  it("a new user starts at step 1 with the defaults (heat Medium, numbing A little)", async () => {
    const { store } = fakeStore();
    expect(await loadOnboarding(store, USER)).toEqual({ completed: false, step: 1, answers: DEFAULT_ANSWERS });
  });

  it("a missing profile row reads as a new user", async () => {
    const { store } = fakeStore({ readProfile: async () => null });
    expect((await loadOnboarding(store, USER)).step).toBe(1);
  });

  it("reports a finished onboarding (AC-01-04)", async () => {
    const { store, state } = fakeStore();
    state.profile.completedAt = "2026-12-18T10:00:00.000Z";
    expect((await loadOnboarding(store, USER)).completed).toBe(true);
  });
});

describe("saveStep", () => {
  it("saves step 1 (homes and name), moves the user to step 2 and logs the step", async () => {
    const { store, state } = fakeStore();
    const { events, rows } = fakeEvents();
    const result = await saveStep(store, events, USER, { step: 1, displayName: "Mei", homes: ["TW", "JP"] }, 4200);
    expect(result).toEqual({ ok: true, step: 2 });
    expect(state.homes).toEqual(["TW", "JP"]);
    expect(state.profile).toMatchObject({ displayName: "Mei", step: 2 });
    expect(rows.map((r) => [r.event_name, r.props])).toEqual([
      ["onboarding_step_completed", { step: 1, duration_ms: 4200, skipped: false }],
    ]);
  });

  it("marks Skip for now on step 1 as skipped (AC-01-09)", async () => {
    const { store } = fakeStore();
    const { events, rows } = fakeEvents();
    await saveStep(store, events, USER, { step: 1, displayName: null, homes: [] }, 10);
    expect(rows[0].props).toEqual({ step: 1, duration_ms: 10, skipped: true });
  });

  it("saves steps 2 and 3 and stores exactly the selected rules", async () => {
    const { store, state } = fakeStore();
    const { events } = fakeEvents();
    expect(await saveStep(store, events, USER, { step: 2, favourites: [{ customDishId: USER }] }, 1)).toEqual({
      ok: true,
      step: 3,
    });
    expect(state.favourites).toEqual([{ customDishId: USER }]);
    expect(await saveStep(store, events, USER, { step: 3, rules: ["vegan"], skipTerms: ["Cilantro"] }, 1)).toEqual({
      ok: true,
      step: 4,
    });
    expect(state.rules).toEqual(["vegan"]);
    expect(state.skipTerms).toEqual(["cilantro"]);
  });

  it("saves step 4 and stays on step 4 (the finish comes next)", async () => {
    const { store, state } = fakeStore();
    state.profile.step = 4;
    const { events } = fakeEvents();
    expect(await saveStep(store, events, USER, { step: 4, heat: "hot", numbing: "bring_the_tingle" }, 1)).toEqual({
      ok: true,
      step: 4,
    });
    expect(state.heat).toEqual({ heat: "hot", numbing: "bring_the_tingle" });
    expect(state.profile.step).toBe(4);
  });

  it("after Back, Continue moves on from the step that was saved", async () => {
    const { store, state } = fakeStore();
    state.profile.step = 3;
    const { events } = fakeEvents();
    // Back to step 1 (stored step 1 after goBack), then Continue: stored step 2.
    await goBack(store, USER, 3);
    await goBack(store, USER, 2);
    expect(state.profile.step).toBe(1);
    expect(await saveStep(store, events, USER, { step: 1, displayName: null, homes: ["TW"] }, 1)).toEqual({
      ok: true,
      step: 2,
    });
  });

  it("refuses bad input, saves nothing and logs onboarding_failed with invalid_input", async () => {
    const { store, state } = fakeStore();
    const { events, rows } = fakeEvents();
    const result = await saveStep(store, events, USER, { step: 3, rules: ["no_raw_fish"], skipTerms: [] }, 1);
    expect(result).toEqual({ ok: false, errorCode: "invalid_input" });
    expect(state.rules).toEqual([]);
    expect(state.profile.step).toBe(1);
    expect(rows.map((r) => [r.event_name, r.props])).toEqual([["onboarding_failed", { step: 3, error_code: "invalid_input" }]]);
  });

  it("reports a database failure as save_failed and keeps the step where it was", async () => {
    const { store, state } = fakeStore({
      saveHomes: async () => {
        throw new Error("saving homes failed: connection reset");
      },
    });
    const { events, rows } = fakeEvents();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await saveStep(store, events, USER, { step: 1, displayName: null, homes: ["TW"] }, 1);
    expect(result).toEqual({ ok: false, errorCode: "save_failed" });
    expect(state.profile.step).toBe(1);
    expect(rows[0]).toMatchObject({ event_name: "onboarding_failed", props: { step: 1, error_code: "save_failed" } });
    errors.mockRestore();
  });

  it("a lost event does not fail a saved step", async () => {
    const { store } = fakeStore();
    const { events } = fakeEvents();
    events.insert = async () => {
      throw new Error("events down");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await saveStep(store, events, USER, { step: 1, displayName: null, homes: [] }, 1)).toEqual({
      ok: true,
      step: 2,
    });
    errors.mockRestore();
  });

  it("logs a whole, non-negative duration", async () => {
    const { store } = fakeStore();
    const { events, rows } = fakeEvents();
    await saveStep(store, events, USER, { step: 1, displayName: null, homes: [] }, -5);
    await saveStep(store, events, USER, { step: 1, displayName: null, homes: [] }, 12.7);
    await saveStep(store, events, USER, { step: 1, displayName: null, homes: [] }, "soon" as never);
    expect(rows.map((r) => r.props.duration_ms)).toEqual([0, 13, 0]);
  });

  it("refuses to change answers after onboarding is finished", async () => {
    const { store, state } = fakeStore();
    state.profile.completedAt = "2026-12-18T10:00:00.000Z";
    const { events } = fakeEvents();
    expect(await saveStep(store, events, USER, { step: 1, displayName: null, homes: ["TW"] }, 1)).toEqual({
      ok: false,
      errorCode: "already_completed",
    });
    expect(state.homes).toEqual([]);
  });
});

describe("goBack (AC-01-02)", () => {
  it("stores the previous step and never goes below step 1", async () => {
    const { store, state } = fakeStore();
    state.profile.step = 3;
    expect(await goBack(store, USER, 3)).toBe(2);
    expect(state.profile.step).toBe(2);
    expect(await goBack(store, USER, 1)).toBe(1);
    expect(state.profile.step).toBe(1);
  });
});

describe("finishOnboarding (AC-01-04)", () => {
  it("marks onboarding finished, so it never shows again", async () => {
    const { store, state } = fakeStore();
    await finishOnboarding(store, USER);
    expect(state.profile.completedAt).not.toBeNull();
    expect((await loadOnboarding(store, USER)).completed).toBe(true);
  });
});

describe("recordOnboardingStarted", () => {
  it("logs onboarding_started for a user who has not started", async () => {
    const { events, rows } = fakeEvents(null);
    expect(await recordOnboardingStarted(events, USER)).toBe(true);
    expect(rows.map((r) => [r.event_name, r.props])).toEqual([["onboarding_started", {}]]);
  });

  it("logs it again after a finished onboarding (Start over begins a new one)", async () => {
    const { events, rows } = fakeEvents("onboarding_completed");
    expect(await recordOnboardingStarted(events, USER)).toBe(true);
    expect(rows).toHaveLength(1);
  });

  it("does not log twice for the same onboarding (reloads, other devices)", async () => {
    const { events, rows } = fakeEvents("onboarding_started");
    expect(await recordOnboardingStarted(events, USER)).toBe(false);
    expect(rows).toHaveLength(0);
  });

  it("never throws when events are unreachable", async () => {
    const { events } = fakeEvents();
    events.latestNamed = async () => {
      throw new Error("down");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordOnboardingStarted(events, USER)).toBe(false);
    errors.mockRestore();
  });
});
