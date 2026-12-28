/**
 * Issue #62: the onboarding finish on the server. "Build my taste" builds and stores the first profile snapshot from
 * the saved answers and returns the reveal (AC-01-21); a failure returns no reveal and keeps every answer (AC-01-22);
 * "Show my picks" marks onboarding finished and logs onboarding_completed (AC-01-23). A favourite that breaks the
 * user's own rules is kept as a taste signal and never recommended back (AC-01-16).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { flavour } from "../../engine/profile/test-fixtures";
import type { ProfileSnapshot } from "../../engine/profile/types";
import { TASTE_CONSTANTS } from "../../engine/config/taste-constants";
import { OPEN_TO_ANYTHING } from "../../engine/templates/identity-tags";
import type { Dish, FlavourVector } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { getEligibleDishes } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { ProfileCatalog, ProfileStore, ProfileUserData } from "../profile/profile-service";
import type { SnapshotTrigger, StoredSnapshot } from "../repos/onboarding";
import type { OnboardingStore } from "./flow";
import { buildMyTaste, completeOnboarding, type FinishDeps } from "./finish";

const TAG_MAX_SHOWN = TASTE_CONSTANTS.TAG_MAX_SHOWN;
const USER = "11111111-1111-4111-8111-111111111111";
const PORK = "SEA-PH-001/ref";
const RAMEN = "EA-JP-044/ref";
const SALAD = "SEA-TH-001/ref";

const DISHES: Dish[] = [
  makeDish({ dishId: PORK, conceptId: "SEA-PH-001", dietary: { pork_free: "not_compatible" }, flavour: flavour({ sour_citrus: 0.9, salty: 0.8 }) }),
  makeDish({ dishId: RAMEN, conceptId: "EA-JP-044", flavour: flavour({ umami: 0.9 }) }),
  makeDish({ dishId: SALAD, conceptId: "SEA-TH-001", flavour: flavour({ herbaceous_green: 0.9 }) }),
];

const catalog: ProfileCatalog = {
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishById: new Map<string, { flavour: FlavourVector }>(DISHES.map((d) => [d.dishId, { flavour: d.flavour }])),
  regionPriors: [],
};

function fakeOnboardingStore(state: { displayName?: string | null; completedAt?: string | null } = {}) {
  const profile = { displayName: state.displayName ?? null, step: 4, completedAt: state.completedAt ?? null };
  const completes: string[] = [];
  const store: OnboardingStore = {
    readProfile: async () => ({ ...profile }),
    setStep: async () => {},
    setDisplayName: async () => {},
    complete: async (userId) => {
      completes.push(userId);
      profile.completedAt = "2026-12-18T10:00:00.000Z";
    },
    getHomes: async () => ["JP", "NL"],
    saveHomes: async () => {},
    getFavourites: async () => [{ dishId: PORK }, { dishId: RAMEN }, { dishId: SALAD }],
    saveFavourites: async () => {},
    getRules: async () => ["pork_free", "peanut_free"],
    saveRules: async () => {},
    getSkipTerms: async () => ["cilantro"],
    saveSkipTerms: async (_u, terms) => [...terms],
    getHeat: async () => ({ heat: "hot", numbing: "a_little", heatChangedAt: null }),
    saveHeat: async () => {},
  };
  return { store, profile, completes };
}

function memoryProfileStore(fail = false) {
  const snapshots: StoredSnapshot[] = [];
  const loaded: ProfileUserData[] = [];
  const store: ProfileStore = {
    async loadUserData() {
      if (fail) throw new Error("database unavailable");
      const data: ProfileUserData = {
        homeRegions: [],
        favourites: [{ dishId: PORK }, { dishId: RAMEN }, { dishId: SALAD }],
        customFlavours: new Map(),
        heat: { heat: "hot", numbing: "a_little", heatChangedAt: null },
        signals: [],
      };
      loaded.push(data);
      return data;
    },
    async latestSnapshots(limit) {
      return [...snapshots].reverse().slice(0, limit);
    },
    async saveSnapshot(snapshot: ProfileSnapshot, trigger: SnapshotTrigger) {
      const stored = { id: `snap-${snapshots.length + 1}`, trigger, snapshot, createdAt: "2026-12-18T10:00:00.000Z" };
      snapshots.push(stored);
      return stored;
    },
  };
  return { store, snapshots, loaded };
}

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return { rows, lastEvent: async () => null, insert: async (row) => void rows.push(row) };
}

function deps(overrides: Partial<FinishDeps> = {}, options: { displayName?: string | null; completedAt?: string | null; failProfile?: boolean } = {}) {
  const onboarding = fakeOnboardingStore(options);
  const profile = memoryProfileStore(options.failProfile);
  const events = memoryEvents();
  const d: FinishDeps = {
    store: onboarding.store,
    events,
    profile: profile.store,
    catalog: async () => catalog,
    startedAt: async () => "2026-12-18T09:55:00.000Z",
    now: () => new Date("2026-12-18T10:00:00.000Z"),
    ...overrides,
  };
  return { deps: d, onboarding, profile, events };
}

describe("buildMyTaste (Build my taste, AC-01-21)", () => {
  it("stores the first profile snapshot (trigger onboarding) and returns the reveal: name and at most 3 tags", async () => {
    const { deps: d, profile, onboarding } = deps({}, { displayName: "Mei" });
    const result = await buildMyTaste(d, USER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(profile.snapshots).toHaveLength(1);
    expect(profile.snapshots[0].trigger).toBe("onboarding");
    expect(result.reveal.displayName).toBe("Mei");
    // AC-01-21 (rewritten 2026-12-24): only taste-profile tags that meet the evidence rule (AC-12-19), possibly none.
    expect(result.reveal.tags.length).toBeLessThanOrEqual(3);
    // Building the profile does not finish onboarding: "Show my picks" does (AC-01-23).
    expect(onboarding.completes).toEqual([]);
  });

  it("uses neutral wording when no name is set (AC-01-08)", async () => {
    const { deps: d } = deps();
    const result = await buildMyTaste(d, USER);
    expect(result.ok && result.reveal.displayName).toBeNull();
  });

  // AC-01-21 (rewritten 2026-12-24, owner decision) and DESIGN 6.2 Reveal: no identity tags or identity capsules; the
  // reveal lists only taste-profile tags that already meet the evidence rule (AC-12-19), so never "Open to anything".
  it("the reveal carries no identity tag: never Open to anything (AC-01-21; PR #354 round 2)", async () => {
    const { deps: d } = deps();
    const result = await buildMyTaste(d, USER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reveal.tags).not.toContain(OPEN_TO_ANYTHING);
  });

  // AC-01-21 (DESIGN 6.2 Reveal) and AC-12-19: the reveal's tags are the Taste profile's tags that meet the evidence
  // rule, ranked, at most TAG_MAX_SHOWN; read through `tasteTags` (the reader My Taste uses), after the profile is
  // stored. A failed read never fails Build my taste: the reveal shows no tags.
  it("with tasteTags set, the reveal carries those Taste profile tags, at most TAG_MAX_SHOWN, read after the snapshot", async () => {
    const ranked = ["Tag 1", "Tag 2", "Tag 3", "Tag 4", "Tag 5", "Tag 6", "Tag 7"];
    let snapshotsAtRead = -1;
    const { deps: d, profile } = deps({
      tasteTags: vi.fn(async () => {
        snapshotsAtRead = profile.snapshots.length;
        return ranked;
      }),
    });
    const result = await buildMyTaste(d, USER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(d.tasteTags).toHaveBeenCalledWith(USER);
    expect(snapshotsAtRead).toBe(1);
    expect(result.reveal.tags).toEqual(ranked.slice(0, TAG_MAX_SHOWN));
    expect(result.reveal.tags).not.toContain(OPEN_TO_ANYTHING);
  });

  it("with tasteTags set, two qualifying tags are passed through as they are", async () => {
    const { deps: d } = deps({ tasteTags: vi.fn(async () => ["Sweet-savory sauce", "Crispy & sauced"]) });
    const result = await buildMyTaste(d, USER);
    expect(result.ok && result.reveal.tags).toEqual(["Sweet-savory sauce", "Crispy & sauced"]);
  });

  it("a failed tag read still builds the profile and returns the reveal with no tags", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d, profile } = deps({
      tasteTags: vi.fn(async () => {
        throw new Error("offline");
      }),
    });
    const result = await buildMyTaste(d, USER);
    errors.mockRestore();
    expect(result.ok).toBe(true);
    expect(result.ok && result.reveal.tags).toEqual([]);
    expect(profile.snapshots).toHaveLength(1);
  });

  it("a failure returns no reveal, logs onboarding_failed and stores nothing (AC-01-22)", async () => {
    const { deps: d, profile, events, onboarding } = deps({}, { failProfile: true });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await buildMyTaste(d, USER);
    errors.mockRestore();
    expect(result).toEqual({ ok: false, errorCode: "save_failed" });
    expect(profile.snapshots).toHaveLength(0);
    expect(onboarding.completes).toEqual([]);
    expect(events.rows.map((r) => [r.event_name, r.props])).toEqual([
      ["onboarding_failed", { step: 4, error_code: "save_failed" }],
    ]);
  });

  it("a catalog that cannot be read is a failure too", async () => {
    const { deps: d } = deps({
      catalog: async () => {
        throw new Error("no active engine_config row");
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await buildMyTaste(d, USER)).ok).toBe(false);
    errors.mockRestore();
  });

  it("refuses a user who already finished onboarding", async () => {
    const { deps: d, profile } = deps({}, { completedAt: "2026-12-17T10:00:00.000Z" });
    expect(await buildMyTaste(d, USER)).toEqual({ ok: false, errorCode: "already_completed" });
    expect(profile.snapshots).toHaveLength(0);
  });
});

describe("a favourite that breaks the user's own rules (AC-01-16)", () => {
  it("is stored as a taste signal in the profile and excluded by eligibility", async () => {
    const { deps: d, profile } = deps();
    const result = await buildMyTaste(d, USER);
    expect(result.ok).toBe(true);

    // Kept as a taste signal: the profile replayed it as a favourite (it is not skipped).
    expect(profile.loaded[0].favourites).toContainEqual({ dishId: PORK });
    const snapshot = profile.snapshots[0].snapshot;
    expect(snapshot.skipped.map((s) => s.id)).not.toContain(PORK);

    // ...and it moved the profile: without it the sour sweet spot is lower.
    const without = memoryProfileStore();
    const original = without.store.loadUserData.bind(without.store);
    without.store.loadUserData = async (o) => ({
      ...(await original(o)),
      favourites: [{ dishId: RAMEN }, { dishId: SALAD }],
    });
    await buildMyTaste({ ...d, profile: without.store }, USER);
    expect(snapshot.dimensions.sour_citrus.sweetSpot).toBeGreaterThan(without.snapshots[0].snapshot.dimensions.sour_citrus.sweetSpot);

    // Never recommended back: the one entry point for eligible dishes drops it for a No pork user.
    const catalogSnapshot: CatalogSnapshot = {
      engineVersion: "test-v1",
      engineConfig: DEFAULT_ENGINE_CONFIG,
      dishes: DISHES,
      dishById: new Map(DISHES.map((x) => [x.dishId, x])),
      regionPriors: [],
      loadMs: 1,
    };
    const eligible = await getEligibleDishes(USER, "today", {
      sessionUserId: async () => USER,
      userRules: async () => makeRules(["pork_free"]),
      catalog: async () => catalogSnapshot,
      events: memoryEvents(),
    });
    expect(eligible.dishById.has(PORK)).toBe(false);
    expect(eligible.dishById.has(RAMEN)).toBe(true);
  });
});

describe("completeOnboarding (Show my picks, AC-01-23)", () => {
  it("marks onboarding finished and logs onboarding_completed with the PRD props, no name", async () => {
    const { deps: d, onboarding, events } = deps({}, { displayName: "Mei" });
    expect(await completeOnboarding(d, USER)).toEqual({ ok: true });
    expect(onboarding.completes).toEqual([USER]);
    expect(events.rows.map((r) => r.event_name)).toEqual(["onboarding_completed"]);
    expect(events.rows[0].props).toEqual({
      duration_ms: 300_000,
      n_homes: 2,
      n_rules: 2,
      n_skip_terms: 1,
      heat: "hot",
      numbing: "a_little",
      has_name: true,
    });
    expect(JSON.stringify(events.rows[0].props)).not.toContain("Mei");
  });

  it("duration_ms is 0 when onboarding_started is missing", async () => {
    const { deps: d, events } = deps({ startedAt: async () => null });
    await completeOnboarding(d, USER);
    expect(events.rows[0].props.duration_ms).toBe(0);
    expect(events.rows[0].props.has_name).toBe(false);
  });

  it("a second tap is harmless: already finished, no second event", async () => {
    const { deps: d, events, onboarding } = deps({}, { completedAt: "2026-12-18T10:00:00.000Z" });
    expect(await completeOnboarding(d, USER)).toEqual({ ok: true });
    expect(onboarding.completes).toEqual([]);
    expect(events.rows).toEqual([]);
  });

  it("a failed save returns ok false and logs nothing", async () => {
    const { deps: d, events } = deps();
    d.store.complete = async () => {
      throw new Error("offline");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await completeOnboarding(d, USER)).toEqual({ ok: false });
    errors.mockRestore();
    expect(events.rows.filter((r) => r.event_name === "onboarding_completed")).toEqual([]);
  });
});
