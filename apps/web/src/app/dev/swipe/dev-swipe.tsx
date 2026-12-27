"use client";

import { useMemo, useState, useSyncExternalStore } from "react";

import type { DietDisplayInput } from "../../../features/diet-tags/model";
import type { DishCardModel } from "../../../features/dish-card/dish-card";
import type { EatThisApi } from "../../../features/eat-this/api";
import { SwipeScreen, type SwipeApi, type SwipeApiState } from "../../../features/swipe/stack/swipe-screen";
import type { PicksRefreshedView } from "../../../features/swipe/refreshed/model";
import type { SwipeDeckCard, SwipeView, WhatGoesIn } from "../../../features/swipe/stack/types";

/**
 * Made-up cards and an in-memory Swipe API for /dev/swipe (issue #73). Place names and flags stand in for places-table
 * rows (JP and NL as in the e2e places seed, and the made-up "Testland" with no flag). Every action the API receives
 * is listed under the deck ("1 wouldnt_order button"), so the e2e tests can compare buttons, keys and drags. The detail sheet
 * (issue #81) adds "detail 1" when it opens, and an in-memory Eat this API lists "meal DEV-1 swipe" and "undo meal". Each card's diet
 * input stands in for the eligibility result for a made-up user with No pork and No dairy (AC-07-14, AC-07-15).
 *
 * `?state=` picks a state for the e2e state tests (issue #74): `first-batch` (the user's first batch ever, with the
 * edge labels of AC-03-35, issue 248), `long-place` (the first batch with a long place name on the first card, for
 * the no-truncation check of DESIGN principle 7), `save-fails` (the
 * first save fails, AC-03-23), `undo-fails` (the first Undo fails, logged "undo {n} failed"; the next works, AC-03-38,
 * issue 329), `out-of-cards` (AC-03-20), `rules-empty` (AC-07-16) and `steady-refresh` (Picks
 * Refreshed with the steady line; otherwise Picks Refreshed has two change lines, issue #82, and lists
 * "refreshed {choice}"). The last card opens the batch recap (issue 249); its Done is listed as one item
 * "done {position}={action}[+{chip}...][+want_to_eat][+skip:{term}...]" per recap dish, separated by spaces, and
 * answers Picks Refreshed. After Done the page hands the screen a second batch of made-up cards (progress 0), standing in
 * for the next state the server builds from the committed batch (AC-03-17). It is read in the browser, so
 * the page stays static; the log's `data-scenario` says when it has been read.
 */

/** Picks Refreshed after Done on the recap (issues #82, issue 249): words as the AC-03-18 change-line templates write them. */
const CHANGED_REFRESH: PicksRefreshedView = {
  steady: false,
  lines: ["New in your taste profile: Sweet-savory sauce.", "More like Oyakodon in your picks."],
  band: null,
};

const STEADY_REFRESH: PicksRefreshedView = {
  steady: true,
  lines: ["Your taste is steady. Your picks are still a good fit."],
  band: null,
};

const noSubscribe = () => () => {};
const readScenario = () => new URLSearchParams(window.location.search).get("state") ?? "";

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
    // A concept with more than one version: the version line (AC-03-06, issue 300).
    version: { label: "With kale", note: "Potato mashed with curly kale, a smoked sausage on top." },
    flavourRows: [{ label: "Rich", level: 4, note: null }],
  }),
  card({
    name: "Test stew",
    description: "A main dish from Testland.",
    meta: { icon: "basket", text: "Beans, onion" },
  }),
  card({ name: "Test pie", description: "A dessert from Testland.", tileHue: 300 }),
];

/** A long, made-up place name as long as the longest in the places table (DESIGN principle 7: never truncated inside
 * a card). Not a real place: real names come only from the places table (AC-06-12). */
/** The second batch after Done (made-up dishes), standing in for the server's next state (AC-03-17). */
const NEXT_CARDS: readonly DishCardModel[] = [
  card({ name: "Test curry", description: "A main dish from Testland.", tileHue: 45 }),
  card({ name: "Test noodles", description: "A main dish from Testland.", tileHue: 160 }),
  card({ name: "Test dumplings", description: "A main dish from Testland.", tileHue: 260 }),
  card({ name: "Test rice", description: "A main dish from Testland.", tileHue: 340 }),
];

const LONG_PLACE: DishCardModel["place"] = { name: "Federal Republic of Long Testland", flag: null };

const RULES: DietDisplayInput["rules"] = ["pork_free", "dairy_free"];

const item = (name: string, optional = false) => ({ name, optional });

/** "What goes in" per card (AC-03-15); the last card has none, so the sheet leaves the section out. */
const GOES_IN: readonly WhatGoesIn[] = [
  { base: [item("Soy sauce"), item("Dashi")], main: [item("Chicken"), item("Egg"), item("Rice")], finish: [item("Mitsuba", true)] },
  { base: [], main: [item("Potato"), item("Kale"), item("Sausage")], finish: [] },
  { base: [item("Onion")], main: [item("Beans")], finish: [] },
  { base: [], main: [], finish: [] },
];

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
  // null on the server and during hydration; then the `state` query parameter ("" when there is none).
  const scenario = useSyncExternalStore(noSubscribe, readScenario, () => null);
  const saveFails = scenario === "save-fails";
  const undoFails = scenario === "undo-fails";
  const steadyRefresh = scenario === "steady-refresh";
  // The view the scenario starts from; the plain batch keeps one `initial` object from the server render on.
  const view =
    scenario === "out-of-cards" || scenario === "rules-empty" || scenario === "first-batch" || scenario === "long-place"
      ? scenario
      : "batch";
  const [log, setLog] = useState<string[]>([]);
  // 1 until Done applies the first batch, then 2: the next batch the server would build.
  const [round, setRound] = useState(1);
  const api = useMemo<SwipeApi>(() => {
    // The batch in progress (mutable on purpose: an in-memory stand-in for the server's rows).
    const batch = { id: "dev", actions: CARDS.map((): string | null => null) };
    const fail = { next: saveFails };
    const undoFail = { next: undoFails };
    // Every card answered is the recap (issue 249): still the batch, until Done.
    const state = (): SwipeApiState => {
      const swiped = batch.actions.filter((a) => a !== null).length;
      return {
        kind: "batch",
        batchId: batch.id,
        cards: batch.actions.map((a, i) => ({ position: i + 1, action: a as SwipeDeckCard["action"] })),
        swiped,
        canUndo: swiped > 0,
      };
    };
    return {
      async act({ position, action, input }) {
        if (fail.next) {
          fail.next = false;
          setLog((l) => [...l, `${position} ${action} ${input} failed`]);
          return { ok: false, stale: false };
        }
        batch.actions[position - 1] = action;
        setLog((l) => [...l, `${position} ${action} ${input}`]);
        return { ok: true, state: state() };
      },
      async done({ answers }) {
        const items = answers.map(
          (a) =>
            `${a.position}=${a.action}` +
            a.chips.map((c) => `+${c}`).join("") +
            (a.wantToEat ? "+want_to_eat" : "") +
            a.skipTerms.map((t) => `+skip:${t.term}`).join(""),
        );
        setLog((l) => [...l, `done ${items.join(" ")}`]);
        batch.id = "dev-2";
        batch.actions = NEXT_CARDS.map(() => null);
        // As the server's next view arrives after the reload Done asks for: after this answer is taken.
        setTimeout(() => setRound(2), 0);
        return { ok: true, state: { kind: "applied", refresh: steadyRefresh ? STEADY_REFRESH : CHANGED_REFRESH } };
      },
      async refreshedChoice(choice) {
        setLog((l) => [...l, `refreshed ${choice}`]);
      },
      async detailOpened({ position }) {
        setLog((l) => [...l, `detail ${position}`]);
      },
      async undo(_batchId, position) {
        if (undoFail.next) {
          undoFail.next = false;
          setLog((l) => [...l, `undo ${position} failed`]);
          return { ok: false, stale: false };
        }
        // As the server does (AC-03-38): that card only while it is the last answered one; a repeat changes nothing.
        const last = batch.actions.findLastIndex((a) => a !== null);
        if (batch.actions[position - 1] === null) return { ok: true, state: state() };
        if (last !== position - 1) return { ok: false, stale: true };
        batch.actions[last] = null;
        setLog((l) => [...l, `undo ${position}`]);
        return { ok: true, state: state() };
      },
    };
  }, [saveFails, undoFails, steadyRefresh]);

  // Eat this in memory: every meal is a new stamp, so the toast reads "Stamped! {dish} added to your Passport."
  const eatApi = useMemo<EatThisApi>(
    () => ({
      async eat({ dishId, source }) {
        setLog((l) => [...l, `meal ${dishId} ${source}`]);
        return {
          mealLogId: `00000000-0000-4000-b000-${dishId.replace(/\D/g, "").padStart(12, "0")}`,
          dishId,
          newStamp: true,
          firstStamp: false,
          firstForPlace: false,
          place: null,
          levelUp: null,
        };
      },
      async undo() {
        setLog((l) => [...l, "undo meal"]);
      },
      async todaysMeals() {
        return [];
      },
    }),
    [],
  );

  // One object per scenario: the screen takes a new `initial` as a new view from the server.
  const initial = useMemo((): SwipeView => {
    if (view === "out-of-cards") return { kind: "out_of_cards" };
    if (view === "rules-empty") return { kind: "rules_empty" };
    if (round === 2) {
      return {
        kind: "batch",
        batchId: "dev-2",
        cards: NEXT_CARDS.map((c, i) => ({ position: i + 1, dishId: `DEV-NEXT-${i + 1}`, action: null, card: c, diet: DIETS[2]!, whatGoesIn: GOES_IN[3]! })),
        total: NEXT_CARDS.length,
        swiped: 0,
        canUndo: false,
        firstBatch: false,
      };
    }
    const cards = view === "long-place" ? [{ ...CARDS[0]!, place: LONG_PLACE }, ...CARDS.slice(1)] : CARDS;
    return {
      kind: "batch",
      batchId: "dev",
      cards: cards.map((c, i) => ({ position: i + 1, dishId: `DEV-${i + 1}`, action: null, card: c, diet: DIETS[i]!, whatGoesIn: GOES_IN[i]! })),
      total: CARDS.length,
      swiped: 0,
      canUndo: false,
      firstBatch: view === "first-batch" || view === "long-place",
    };
  }, [view, round]);

  return (
    <>
      <SwipeScreen initial={initial} api={api} eatApi={eatApi} />
      <ol data-testid="swipe-log" data-scenario={scenario ?? undefined} aria-label="Recorded swipes" className="sr-only">
        {log.map((entry, i) => (
          <li key={i}>{entry}</li>
        ))}
      </ol>
    </>
  );
}
