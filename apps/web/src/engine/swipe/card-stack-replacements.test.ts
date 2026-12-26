// Issue #286: onboarding No impression replacements in the card stack (docs/features/12-taste-model.md AC-12-11,
// AC-12-10 step 7, AC-12-26; docs/features/01-onboarding.md AC-01-24).
//
// The replacement itself (one per No impression, at most ONBOARDING_REPLACEMENTS_MAX) is tested in card-stack.test.ts
// (#243). This file holds the case where two rules of the spec meet: AC-12-11 caps the onboarding stack at
// HOME_CARD_MAX home cards, and AC-12-10 step 7 turns the stack to home staples after NOIMP_STREAK No impressions
// in a row. Neither rule says which wins in onboarding. This test follows the default proposed in
// .agent-handoff/286/tests.md, open question Q1 (HOME_CARD_MAX wins in onboarding: staples fill the cards still
// to come only while the cap allows), pending the owner. If the owner picks the other reading, this test changes.
//
// Synthetic fixture only (tests/taste/fixtures.ts STACK_DISHES; home CN). STACK_HOME rows 0-7 are home staples
// (P = 0.9 x 0.95 = 0.855 or 0.9 x 0.90 = 0.81 >= STAPLE_P 0.8), so the home pool alone could fill every card.
import { describe, expect, it } from "vitest";

import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import { STACK_DISHES, catalogOf, toEligibilityDish, type SyntheticDish } from "../../../tests/taste/fixtures";
import { buildBatch } from "./card-stack";

const NOW = "2026-12-24T12:00:00.000Z";
const SEEDS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];
const catalog = catalogOf(STACK_DISHES);
const isHome = (id: string): boolean => catalog.get(id)?.country === "CN";

/** The whole onboarding stack as shown when the user answers each next card with `kinds`, then the rest unanswered. */
function shownStack(seed: string, kinds: readonly ("no_impression" | "would_order")[]): string[] {
  const base = {
    kind: "onboarding" as const,
    seed,
    now: NOW,
    homes: ["CN"],
    events: [],
    catalog,
    isEligible: (d: unknown) => eligible(toEligibilityDish(d as SyntheticDish), makeRules()).ok,
  };
  let cards = buildBatch({ ...base, inBatch: [] }).cards.map((c) => c.version_id);
  const inBatch: { version_id: string; answer: "no_impression" | "would_order" }[] = [];
  for (const answer of kinds) {
    const id = cards[0];
    if (id === undefined) break;
    inBatch.push({ version_id: id, answer });
    cards = buildBatch({ ...base, inBatch }).cards.map((c) => c.version_id);
  }
  return [...inBatch.map((b) => b.version_id), ...cards];
}

describe("onboarding: HOME_CARD_MAX holds also in staple mode (AC-12-11, AC-12-10 step 7; #286 open question Q1, default)", () => {
  it("NOIMP_STREAK No impressions in a row: the stack shows ONBOARDING_CARDS + replacements and at most HOME_CARD_MAX home cards", () => {
    const streak = Array.from({ length: K.NOIMP_STREAK }, () => "no_impression" as const);
    for (const seed of SEEDS) {
      const shown = shownStack(seed, streak);
      expect(shown, `seed ${seed}`).toHaveLength(K.ONBOARDING_CARDS + Math.min(K.NOIMP_STREAK, K.ONBOARDING_REPLACEMENTS_MAX));
      expect(shown.filter(isHome).length, `seed ${seed}`).toBeLessThanOrEqual(K.HOME_CARD_MAX);
    }
  });

  it("control: with the No impressions not in a row (no staple mode) the cap already holds", () => {
    const kinds = ["no_impression", "would_order", "no_impression", "would_order", "no_impression"] as const;
    for (const seed of SEEDS) {
      const shown = shownStack(seed, kinds);
      expect(shown, `seed ${seed}`).toHaveLength(K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX);
      expect(shown.filter(isHome).length, `seed ${seed}`).toBeLessThanOrEqual(K.HOME_CARD_MAX);
    }
  });
});
