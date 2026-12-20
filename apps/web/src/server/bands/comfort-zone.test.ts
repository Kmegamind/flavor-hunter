import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { snapshot } from "../../engine/bands/test-fixtures";
import type { ProfileSnapshot } from "../../engine/profile/types";
import {
  loadAllFlavors,
  loadComfortZone,
  openAllFlavors,
  recordBandsHelpOpened,
  type ComfortZoneDeps,
  type StoredBandSnapshot,
} from "./comfort-zone";

const stored = (id: string, createdAt: string, snap: ProfileSnapshot, trigger = "swipe"): StoredBandSnapshot => ({
  id,
  trigger,
  snapshot: snap,
  createdAt,
});

const ONBOARDING = stored("s1", "2026-12-01T10:00:00.000Z", snapshot({ chili_heat: { uncertain: true } }), "onboarding");
const REFRESHED = stored(
  "s2",
  "2026-12-02T10:00:00.000Z",
  snapshot({ chili_heat: { low: 0.4, high: 0.9, sweetSpot: 0.7, uncertain: false } }),
);

function deps(snaps: StoredBandSnapshot[], lastOpen: string | null, overrides: Partial<ComfortZoneDeps> = {}) {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  const newestFirst = [...snaps].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const d: ComfortZoneDeps = {
    latestSnapshots: async (_u, limit) => newestFirst.slice(0, limit),
    snapshotAtOrBefore: async (_u, iso) => newestFirst.find((s) => s.createdAt <= iso) ?? null,
    lastMyTasteOpenedAt: async () => lastOpen,
    logEvent: async (_u, name, props) => {
      events.push({ name, props });
    },
    ...overrides,
  };
  return { d, events };
}

describe("loadComfortZone (AC-05-05 to AC-05-08, AC-05-12)", () => {
  it("is null when there is no snapshot yet (the section is not shown)", async () => {
    expect(await loadComfortZone(deps([], null).d, "u")).toBeNull();
  });

  it("gives the six rows in order with words, ends and the display band, no change right after onboarding", async () => {
    const view = await loadComfortZone(deps([ONBOARDING], null).d, "u");
    expect(view!.rows.map((r) => r.name)).toEqual(["Heat", "Sour", "Sweet", "Umami", "Richness", "Funk"]);
    const heat = view!.rows[0];
    expect(heat).toMatchObject({ ends: ["mild", "hot"], low: 0.25, high: 0.75, sweetSpot: 0.5, uncertain: true });
    expect(heat.changed).toBe(false);
    expect(heat.previous).toBeNull();
    expect(heat.label).toBe("Heat: you enjoy mild to hot, sweet spot is medium. Still learning.");
  });

  it("marks a band Changed, with its old extent, on the first visit after a refresh", async () => {
    const { d } = deps([ONBOARDING, REFRESHED], "2026-12-01T12:00:00.000Z");
    const heat = (await loadComfortZone(d, "u"))!.rows[0];
    expect(heat.changed).toBe(true);
    expect(heat.previous).toEqual({ low: 0.25, high: 0.75, sweetSpot: 0.5 });
    expect(heat).toMatchObject({ low: 0.4, high: 0.9, sweetSpot: 0.7 });
    expect(heat.label).toBe("Heat: you enjoy medium to hot, sweet spot is hot. Changed.");
    // Unmoved bands stay as they are.
    expect((await loadComfortZone(d, "u"))!.rows.slice(1).every((r) => !r.changed && r.previous === null)).toBe(true);
  });

  it("drops Changed on the visit after (My Taste opened after the refresh)", async () => {
    const view = await loadComfortZone(deps([ONBOARDING, REFRESHED], "2026-12-02T11:00:00.000Z").d, "u");
    expect(view!.rows.some((r) => r.changed)).toBe(false);
  });

  it("compares with what the user last saw, across several refreshes", async () => {
    const third = stored("s3", "2026-12-03T10:00:00.000Z", REFRESHED.snapshot);
    // Last visit between s1 and s2: s3 equals s2, but heat still moved since the last visit.
    const view = await loadComfortZone(deps([ONBOARDING, REFRESHED, third], "2026-12-01T12:00:00.000Z").d, "u");
    expect(view!.rows[0].changed).toBe(true);
    expect(view!.rows[0].previous).toEqual({ low: 0.25, high: 0.75, sweetSpot: 0.5 });
  });

  it("shows Changed when My Taste was never opened, comparing with the previous snapshot", async () => {
    const view = await loadComfortZone(deps([ONBOARDING, REFRESHED], null).d, "u");
    expect(view!.rows[0].changed).toBe(true);
  });

  it("never shows Changed when the newest snapshot is from onboarding (Start over)", async () => {
    const again = stored("s3", "2026-12-03T10:00:00.000Z", ONBOARDING.snapshot, "onboarding");
    const view = await loadComfortZone(deps([REFRESHED, again], "2026-12-01T00:00:00.000Z").d, "u");
    expect(view!.rows.some((r) => r.changed)).toBe(false);
  });

  it("shows every band as Still learning for a user fresh from onboarding (AC-05-12)", async () => {
    const fresh = snapshot(
      Object.fromEntries(
        ["chili_heat", "sour_citrus", "sweet", "umami", "richness", "funky_ferment"].map((d) => [d, { uncertain: true }]),
      ),
    );
    const view = await loadComfortZone(deps([stored("s", "2026-12-01T00:00:00.000Z", fresh, "onboarding")], null).d, "u");
    expect(view!.rows.every((r) => r.uncertain && r.label.endsWith("Still learning."))).toBe(true);
  });
});

describe("loadAllFlavors (AC-05-11)", () => {
  it("lists every weighted dimension, the six first, and hides dimensions without weight (failed validation)", async () => {
    const weighted = [
      "sweet",
      "salty",
      "sour_citrus",
      "umami",
      "richness",
      "chili_heat",
      "warm_earthy_spice",
      "herbaceous_green",
      "allium_pungent",
      "fracturability",
      "funky_ferment",
    ] as const;
    const snap = snapshot({}, weighted);
    const view = await loadAllFlavors(deps([stored("s", "2026-12-01T00:00:00.000Z", snap, "onboarding")], null).d, "u");
    expect(view!.rows.map((r) => r.name)).toEqual([
      "Heat",
      "Sour",
      "Sweet",
      "Umami",
      "Richness",
      "Funk",
      "Salt",
      "Warm spice",
      "Herbs",
      "Garlic",
      "Crunch",
    ]);
    expect(view!.rows).toHaveLength(11);
    expect(view!.rows.map((r) => r.dimension)).not.toContain("sour_ferment");
    expect(view!.rows.every((r) => !r.changed)).toBe(true);
  });

  it("is null without a snapshot", async () => {
    expect(await loadAllFlavors(deps([], null).d, "u")).toBeNull();
  });
});

describe("events", () => {
  it("logs all_flavors_opened and bands_help_opened with no props, never throwing", async () => {
    const { d, events } = deps([], null);
    await openAllFlavors(d, "u");
    expect(await recordBandsHelpOpened(d.logEvent, "u")).toBe(true);
    expect(events).toEqual([
      { name: "all_flavors_opened", props: {} },
      { name: "bands_help_opened", props: {} },
    ]);
    const failing = deps([], null, { logEvent: async () => Promise.reject(new Error("down")) }).d;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(openAllFlavors(failing, "u")).resolves.toBeUndefined();
    expect(await recordBandsHelpOpened(failing.logEvent, "u")).toBe(false);
    quiet.mockRestore();
  });
});
