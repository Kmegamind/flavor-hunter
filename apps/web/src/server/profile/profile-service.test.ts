// Issue #51: the profile service, with an in-memory store (the same checks run on the local Supabase stack in
// tests/db/profile-service.test.ts).
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { flavour, priorRows } from "../../engine/profile/test-fixtures";
import type { ProfileSignal, ProfileSnapshot } from "../../engine/profile/types";
import type { FlavourVector } from "../../engine/types";
import type { SnapshotTrigger, StoredSnapshot } from "../repos/onboarding";
import {
  buildUserProfile,
  profileInputFrom,
  readProfile,
  rebuildProfile,
  type ProfileCatalog,
  type ProfileStore,
  type ProfileUserData,
} from "./profile-service";

const RAMEN = "EA-JP-044/ref";
const MAPO = "EA-CN-112/ref";
const SALAD = "SEA-TH-001/ref";
const CUSTOM = "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f";

const catalog: ProfileCatalog = {
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishById: new Map<string, { flavour: FlavourVector }>([
    [RAMEN, { flavour: flavour({ umami: 0.9, richness: 0.8, salty: 0.7 }) }],
    [MAPO, { flavour: flavour({ chili_heat: 0.9, umami: 0.7, richness: 0.6 }) }],
    [SALAD, { flavour: flavour({ sour_citrus: 0.8, herbaceous_green: 0.9, richness: 0.1 }) }],
  ]),
  regionPriors: [...priorRows("East Asia", 0.45), ...priorRows("Southeast Asia", 0.55)],
};

/** An in-memory ProfileStore: signals and snapshots kept in arrays, the clock advanced by hand. */
function memoryStore(data: Partial<ProfileUserData> = {}) {
  let clock = Date.UTC(2026, 11, 18, 9);
  const tick = () => new Date((clock += 1000)).toISOString();
  let n = 0;
  const signals: ProfileSignal[] = [];
  const snapshots: StoredSnapshot[] = [];
  const loads: { includeUndone: boolean }[] = [];
  const store: ProfileStore = {
    async loadUserData(options) {
      loads.push(options);
      return {
        homeRegions: data.homeRegions ?? ["East Asia"],
        favourites: data.favourites ?? [],
        customFlavours: data.customFlavours ?? new Map(),
        heat: data.heat === undefined ? { heat: "medium", numbing: "a_little", heatChangedAt: null } : data.heat,
        signals: signals.filter((s) => options.includeUndone || s.undoneAt === null),
      };
    },
    async latestSnapshots(limit) {
      return [...snapshots].reverse().slice(0, limit);
    },
    async saveSnapshot(snapshot: ProfileSnapshot, trigger: SnapshotTrigger) {
      const stored = { id: `snap-${++n}`, trigger, snapshot, createdAt: tick() };
      snapshots.push(stored);
      return stored;
    },
  };
  return {
    store,
    loads,
    snapshots,
    tick,
    record(kind: ProfileSignal["kind"], dishId: string, extra: Partial<ProfileSignal> = {}): ProfileSignal {
      const s: ProfileSignal = { id: `sig-${++n}`, kind, dishId, source: "card", createdAt: tick(), undoneAt: null, ...extra };
      signals.push(s);
      return s;
    },
    undo(id: string) {
      const i = signals.findIndex((s) => s.id === id);
      signals[i] = { ...signals[i], undoneAt: tick() };
    },
  };
}

describe("profile service", () => {
  it("undoing a signal then rebuilding equals never recording it (AC-04-15)", async () => {
    const withUndo = memoryStore();
    withUndo.record("positive", RAMEN);
    const undone = withUndo.record("negative", MAPO);
    withUndo.record("too_much", MAPO, { dimension: "chili_heat" });
    withUndo.undo(undone.id);

    const never = memoryStore();
    never.record("positive", RAMEN);
    never.record("too_much", MAPO, { dimension: "chili_heat" });

    const a = await buildUserProfile(withUndo.store, catalog);
    const b = await buildUserProfile(never.store, catalog);
    expect(a.dimensions).toEqual(b.dimensions);
    expect(a.appliedSignalIds).not.toContain(undone.id);
    expect(a.appliedSignalIds).toHaveLength(2);

    // And the undone signal really moved the profile while it stood.
    const standing = memoryStore();
    standing.record("positive", RAMEN);
    standing.record("negative", MAPO);
    standing.record("too_much", MAPO, { dimension: "chili_heat" });
    expect((await buildUserProfile(standing.store, catalog)).dimensions).not.toEqual(a.dimensions);
  });

  it("assembles the engine input: homes, catalog and custom favourites, heat, signals and their flavours", () => {
    const signal: ProfileSignal = {
      id: "s1", kind: "positive", dishId: SALAD, source: "swipe", createdAt: "2026-12-18T09:00:00.000Z", undoneAt: null,
    };
    const custom = flavour({ sweet: 0.9 });
    const input = profileInputFrom(
      {
        homeRegions: ["East Asia", "Southeast Asia"],
        favourites: [{ dishId: RAMEN }, { customDishId: CUSTOM }, { dishId: "GONE-XX-001/ref" }],
        customFlavours: new Map([[CUSTOM, custom]]),
        heat: { heat: "hot", numbing: "no_numbing", heatChangedAt: "2026-12-17T10:00:00.000Z" },
        signals: [signal],
      },
      catalog,
    );
    expect(input.homeRegions).toEqual(["East Asia", "Southeast Asia"]);
    expect(input.regionPriors).toBe(catalog.regionPriors);
    expect(input.heat).toBe("hot");
    expect(input.heatChangedAt).toBe("2026-12-17T10:00:00.000Z");
    expect(input.favourites).toEqual([RAMEN, CUSTOM, "GONE-XX-001/ref"]);
    expect(input.signals).toEqual([signal]);
    expect(input.flavours.get(RAMEN)).toBe(catalog.dishById.get(RAMEN)!.flavour);
    expect(input.flavours.get(CUSTOM)).toBe(custom);
    expect(input.flavours.get(SALAD)).toBe(catalog.dishById.get(SALAD)!.flavour);
    // A dish that left the catalog has no flavour; the engine lists it as skipped instead of failing.
    expect(input.flavours.has("GONE-XX-001/ref")).toBe(false);
    expect(input.flavours.has(MAPO)).toBe(false);
    expect(input.asOf).toBeUndefined();
  });

  it("without a heat answer it seeds from the strictest heat, like the eligibility rules (fails closed)", () => {
    const input = profileInputFrom(
      { homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] },
      catalog,
    );
    expect(input.heat).toBe("not_spicy");
    expect(input.heatChangedAt).toBeNull();
  });

  it("a dish that left the catalog is skipped, not fatal", async () => {
    const m = memoryStore({ favourites: [{ dishId: "GONE-XX-001/ref" }] });
    const gone = m.record("positive", "GONE-XX-002/ref");
    const profile = await buildUserProfile(m.store, catalog);
    expect(profile.skipped).toEqual([
      { id: "GONE-XX-001/ref", reason: "unknown_dish" },
      { id: gone.id, reason: "unknown_dish" },
    ]);
  });

  it("reads only standing signals for the current profile, and undone ones too when replaying asOf", async () => {
    const m = memoryStore();
    const s = m.record("positive", RAMEN);
    const asOf = m.tick();
    m.undo(s.id);

    const now = await buildUserProfile(m.store, catalog);
    expect(now.appliedSignalIds).toEqual([]);
    expect(m.loads.at(-1)).toEqual({ includeUndone: false });

    // The profile behind picks shown at asOf still has the signal: it was undone later (AC-04-12).
    const then = await buildUserProfile(m.store, catalog, { asOf });
    expect(then.appliedSignalIds).toEqual([s.id]);
    expect(then.asOf).toBe(asOf);
    expect(m.loads.at(-1)).toEqual({ includeUndone: true });
  });

  it("rebuildProfile stores a snapshot with its trigger and returns the previous one for 'Changed'", async () => {
    const m = memoryStore();
    const first = await rebuildProfile(m.store, catalog, "onboarding");
    expect(first.previous).toBeNull();
    expect(first.current).toMatchObject({ trigger: "onboarding" });
    expect(first.current.snapshot.engineVersion).toBe(DEFAULT_ENGINE_CONFIG.version);

    m.record("positive", SALAD, { source: "swipe" });
    const second = await rebuildProfile(m.store, catalog, "swipe");
    expect(second.previous).toEqual(first.current);
    expect(second.current.trigger).toBe("swipe");
    expect(second.current.snapshot.dimensions).not.toEqual(first.current.snapshot.dimensions);
    expect(m.snapshots).toHaveLength(2);

    expect(await readProfile(m.store)).toEqual({ current: second.current, previous: first.current });
  });

  it("readProfile is empty before the first snapshot", async () => {
    expect(await readProfile(memoryStore().store)).toEqual({ current: null, previous: null });
  });
});
