// Test-only helpers for the taste profile: flavour vectors, prior rows, signals and a seeded synthetic user.
// Imported only by *.test.ts files.
import { FLAVOUR_DIMENSIONS, HEAT_LEVELS, type FlavourDimension, type FlavourVector } from "../types";
import type { ProfileInput, ProfileSignal, RegionPriorRow, SignalKind, SignalSource } from "./types";

/** A flavour vector with every dimension at `base` (default 0.5), with overrides. */
export function flavour(overrides: Partial<Record<FlavourDimension, number>> = {}, base = 0.5): FlavourVector {
  const out = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, base])) as Record<FlavourDimension, number>;
  return { ...out, ...overrides };
}

/** Main-dish prior rows for one region: every dimension at `mean` / `sd`, with per-dimension overrides. */
export function priorRows(
  region: string,
  mean = 0.4,
  sd = 0.15,
  overrides: Partial<Record<FlavourDimension, { mean: number; sd: number }>> = {},
): RegionPriorRow[] {
  return FLAVOUR_DIMENSIONS.map((dimension) => ({
    region,
    mealGroup: "main" as const,
    dimension,
    priorMean: overrides[dimension]?.mean ?? mean,
    priorSd: overrides[dimension]?.sd ?? sd,
  }));
}

let counter = 0;

/** One signal; ids and timestamps increase with each call unless given. */
export function signal(
  kind: SignalKind,
  dishId: string,
  extra: Partial<Omit<ProfileSignal, "kind" | "dishId">> = {},
): ProfileSignal {
  counter += 1;
  return {
    id: extra.id ?? `sig-${String(counter).padStart(5, "0")}`,
    kind,
    dishId,
    source: extra.source ?? "feedback",
    createdAt: extra.createdAt ?? new Date(Date.UTC(2026, 11, 1) + counter * 60_000).toISOString(),
    undoneAt: extra.undoneAt ?? null,
    ...(extra.dimension ? { dimension: extra.dimension } : {}),
  };
}

/** A minimal onboarding input: one home region, medium heat, no favourites or signals. */
export function baseInput(overrides: Partial<ProfileInput> = {}): ProfileInput {
  return {
    homeRegions: ["East Asia"],
    regionPriors: priorRows("East Asia"),
    heat: "medium",
    favourites: [],
    signals: [],
    flavours: new Map(),
    ...overrides,
  };
}

/** Mulberry32: a small seeded PRNG so synthetic users are reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS: readonly SignalKind[] = ["positive", "neutral", "negative", "too_much", "too_little"];
const SOURCES: readonly SignalSource[] = ["feedback", "card", "swipe"];

/** A reproducible synthetic user: 2 homes, 3 favourites, 40 signals over 30 dishes (about 10 % undone). */
export function syntheticUser(seed: number): ProfileInput {
  const rnd = seededRandom(seed);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const flavours = new Map<string, FlavourVector>();
  for (let i = 0; i < 30; i += 1) {
    const v = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, round(rnd())])) as Record<FlavourDimension, number>;
    flavours.set(`D-${String(i).padStart(3, "0")}`, v);
  }
  const dishIds = [...flavours.keys()];
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const signals: ProfileSignal[] = [];
  for (let i = 0; i < 40; i += 1) {
    const kind = pick(KINDS);
    const createdAt = new Date(Date.UTC(2026, 11, 1) + i * 3_600_000).toISOString();
    signals.push({
      id: `S-${seed}-${String(i).padStart(3, "0")}`,
      kind,
      dishId: pick(dishIds),
      source: pick(SOURCES),
      createdAt,
      undoneAt: rnd() < 0.1 ? new Date(Date.parse(createdAt) + 60_000).toISOString() : null,
      ...(kind === "too_much" || kind === "too_little" ? { dimension: pick(FLAVOUR_DIMENSIONS) } : {}),
    });
  }
  return {
    homeRegions: ["East Asia", "Southeast Asia"],
    regionPriors: [
      ...priorRows("East Asia", 0.45, 0.18, { umami: { mean: 0.7, sd: 0.12 } }),
      ...priorRows("Southeast Asia", 0.5, 0.2, { sour_citrus: { mean: 0.6, sd: 0.15 } }),
    ],
    heat: pick(HEAT_LEVELS),
    favourites: dishIds.slice(0, 3),
    signals,
    flavours,
  };
}
