"use client";

import { useMemo, useState } from "react";

import type { DietDisplayInput } from "../../../features/diet-tags/model";
import type { DishCardModel } from "../../../features/dish-card/dish-card";
import { SwipeScreen, type SwipeApi, type SwipeApiState } from "../../../features/swipe/stack/swipe-screen";
import type { SwipeDeckCard } from "../../../features/swipe/stack/types";

/**
 * Made-up cards and an in-memory Swipe API for /dev/swipe (issue #73). Place names and flags stand in for places-table
 * rows (JP and NL as in the e2e places seed, and the made-up "Testland" with no flag). Every action the API receives
 * is listed under the deck ("1 nope button"), so the e2e tests can compare buttons, keys and drags. Each card's diet
 * input stands in for the eligibility result for a made-up user with No pork and No dairy (AC-07-14, AC-07-15).
 */

const card = (over: Partial<DishCardModel> & Pick<DishCardModel, "name">): DishCardModel => ({
  nativeName: null,
  description: "A main dish.",
  emoji: null,
  tileHue: 200,
  place: { name: "Testland", flag: null },
  tag: null,
  meta: null,
  reason: "",
  flavourRows: [],
  ...over,
});

const CARDS: readonly DishCardModel[] = [
  card({
    name: "Oyakodon",
    nativeName: { text: "\u89aa\u5b50\u4e3c", lang: "ja" },
    description: "A main dish from Japan.",
    tileHue: 30,
    place: { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
    meta: { icon: "basket", text: "Soy sauce, dashi, chicken, egg, rice" },
    flavourRows: [
      { label: "Savory", level: 4, note: null },
      { label: "Sweet", level: 3, note: null },
    ],
  }),
  card({
    name: "Stamppot",
    description: "A main dish from Netherlands.",
    tileHue: 120,
    place: { name: "Netherlands", flag: "\u{1F1F3}\u{1F1F1}" },
    meta: { icon: "basket", text: "Potato, kale, sausage" },
    flavourRows: [{ label: "Rich", level: 4, note: null }],
  }),
  card({
    name: "Test stew",
    description: "A main dish from Testland.",
    meta: { icon: "basket", text: "Beans, onion" },
  }),
  card({ name: "Test pie", description: "A dessert from Testland.", tileHue: 300 }),
];

const RULES: DietDisplayInput["rules"] = ["pork_free", "dairy_free"];

const DIETS: readonly DietDisplayInput[] = [
  { rules: RULES, notes: [], hiddenIngredientRisks: "Dashi is made with fish" },
  {
    rules: RULES,
    notes: [{ rule: "pork_free", text: "Ask for it without the pork." }],
    hiddenIngredientRisks: null,
  },
  { rules: RULES, notes: [], hiddenIngredientRisks: null },
  { rules: RULES, notes: [], hiddenIngredientRisks: null },
];

export function DevSwipe() {
  const [log, setLog] = useState<string[]>([]);
  const api = useMemo<SwipeApi>(() => {
    const actions: (string | null)[] = CARDS.map(() => null);
    const state = (): SwipeApiState => {
      const swiped = actions.filter((a) => a !== null).length;
      if (swiped === CARDS.length) return { kind: "applied", refresh: { steady: true } };
      return {
        kind: "batch",
        batchId: "dev",
        cards: actions.map((a, i) => ({ position: i + 1, action: a as SwipeDeckCard["action"] })),
        swiped,
        canUndo: swiped > 0,
      };
    };
    return {
      async act({ position, action, input }) {
        actions[position - 1] = action;
        setLog((l) => [...l, `${position} ${action} ${input}`]);
        return { ok: true, state: state() };
      },
      async undo() {
        const last = actions.findLastIndex((a) => a !== null);
        if (last < 0) return { ok: false, stale: true };
        actions[last] = null;
        setLog((l) => [...l, `undo ${last + 1}`]);
        return { ok: true, state: state() };
      },
    };
  }, []);

  const initial = {
    kind: "batch" as const,
    batchId: "dev",
    cards: CARDS.map((c, i) => ({ position: i + 1, dishId: `DEV-${i + 1}`, action: null, card: c, diet: DIETS[i] })),
    total: CARDS.length,
    swiped: 0,
    canUndo: false,
  };

  return (
    <>
      <SwipeScreen initial={initial} api={api} />
      <ol data-testid="swipe-log" aria-label="Recorded swipes" className="sr-only">
        {log.map((entry, i) => (
          <li key={i}>{entry}</li>
        ))}
      </ol>
    </>
  );
}
