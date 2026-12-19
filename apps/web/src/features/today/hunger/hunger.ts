import type { Hunger } from "../../../engine/today/rank-today";

/**
 * The Today hunger levels (docs/features/02-today.md AC-02-01, AC-02-02; DESIGN 6.3 items 2-3): Peckish, Hungry,
 * Starving, Hungry selected by default, each with its helper line. The values are the engine's `Hunger` levels.
 */
export interface HungerOption {
  readonly value: Hunger;
  readonly label: string;
  readonly helper: string;
}

export const HUNGER_OPTIONS: readonly HungerOption[] = [
  { value: "peckish", label: "Peckish", helper: "Something small to tide you over" },
  { value: "hungry", label: "Hungry", helper: "A proper meal, nothing too heavy" },
  { value: "starving", label: "Starving", helper: "Big, filling and fast" },
];

export const DEFAULT_HUNGER: Hunger = "hungry";

export function helperLine(hunger: Hunger): string {
  return HUNGER_OPTIONS.find((o) => o.value === hunger)!.helper;
}

export function isHunger(value: string): value is Hunger {
  return HUNGER_OPTIONS.some((o) => o.value === value);
}
