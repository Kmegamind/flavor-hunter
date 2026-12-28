"use client";

import type { ReactNode } from "react";

import type { TodayPickView } from "../../server/today/picks";
import { buttonClasses, PlaceMark } from "../../ui";
import { useCardFlip } from "../recipe/card-flip";
import { isSwappedPick } from "../swaps/today-swaps";

import type { EatThisSource, TodayCardContext } from "./api";
import { EatThisButton } from "./eat-this-button";
import { useEatThis } from "./eat-this-state";

/** The card's place as the places table gives it (AC-06-12), or the cuisine region with no flag (AC-06-11). */
export interface StampedPlace {
  readonly name: string;
  readonly flag: string | null;
}

/** Where a Today pick sits, for the `eat_this` event; `swapped`: the card shows a swapped-in dish (issue #84). */
export function todayContextOf(pick: TodayPickView): TodayCardContext {
  return {
    segment: pick.segment,
    slot: pick.slot,
    isHomePick: pick.isHomePick,
    tag: pick.tag,
    swapped: isSwappedPick(pick),
  };
}

/**
 * The Today card's actions row (issue #70; AC-02-14, AC-02-23 to AC-02-25): Eat this (prominent, flexible width),
 * Recipe (bordered) and the ⋯ menu (DESIGN 5.7 item 8). Eat this is the real button; the Today screen provides the
 * Eat this state and the toasts. Recipe is a button that turns the card to its recipe back (issue 254, AC-02-29,
 * AC-08-25, DESIGN 5.7a; ../recipe/card-flip.tsx).
 *
 * Under the row, once the meal is saved and for the rest of the local day (also after a reload), the Stamped line
 * (issue 226, AC-02-35, DESIGN 5.7 item 8). Undo of the meal removes it (AC-02-24).
 */
export function TodayEatThis({ pick, menu, place }: { pick: TodayPickView; menu: ReactNode; place?: StampedPlace }) {
  const dish = { dishId: pick.dish.dishId, name: pick.dish.name };
  const source: EatThisSource = "today";
  const today = todayContextOf(pick);
  const { done, press } = useEatThis(dish, source, today);
  const flip = useCardFlip();
  return (
    <div data-dish-id={pick.dish.dishId} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <EatThisButton className="flex-1" dish={dish} source={source} today={today} />
        <button
          ref={flip?.recipeButtonRef}
          type="button"
          onClick={() => flip?.turnToBack()}
          className={buttonClasses("bordered")}
        >
          Recipe
        </button>
        {menu}
      </div>
      {done && place && <StampedLine place={place} press={press} />}
    </div>
  );
}

/**
 * "{stamp mark} Stamped · {place mark} {place}" in footnote secondary (DESIGN 5.7 item 8): the stamp mark is a 16 px
 * circle with a 2 px accent ring, the place mark the table's flag or the map pin (both decorative), so a screen reader
 * reads "Stamped · {place}". It appears with the card cross-fade (motion 5; instant under Reduce Motion). `press`:
 * the saved Eat this was a first stamp from a new place or a level-up, so the mark plays `stamp-press` once (motion
 * 11, AC-06-18; globals.css; cut to 1 ms under Reduce Motion, so the mark appears still).
 */
function StampedLine({ place, press = false }: { place: StampedPlace; press?: boolean }) {
  return (
    <p className="flex items-center gap-1 text-footnote text-label-secondary transition-opacity duration-(--duration-base) ease-(--ease-standard) starting:opacity-0">
      <span
        aria-hidden="true"
        data-motion={press ? "stamp-press" : undefined}
        className={`size-4 shrink-0 rounded-capsule border-2 border-accent ${press ? "motion-stamp-press" : ""}`}
      />
      {"Stamped \u00b7 "}
      <PlaceMark flag={place.flag} />{" "}
      <span>{place.name}</span>
    </p>
  );
}
