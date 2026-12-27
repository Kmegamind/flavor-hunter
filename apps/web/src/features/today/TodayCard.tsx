"use client";

import type { TodayPickView } from "../../server/today/picks";
import { PlaceholderCard } from "../../ui";
import { CardCaptionLine, TodayCardMenu, type TodayBoard } from "../card-menu/today-card-menu";
import { dietSlots } from "../diet-tags/diet-tags";
import { DishCard } from "../dish-card/dish-card";
import { TodayEatThis } from "../eat-this/today-eat-this";
import { TodayReason } from "../reasons/today-reason";
import { TodaySwaps } from "../swaps/today-swaps";

import { todayCardModel, type TodayPlace } from "./card-model";

/**
 * One Today card (issue #66, AC-02-14): the shared dish card with its Today slots. Each slot lives in its own
 * feature folder (reasons/, eat-this/, card-menu/, swaps/), so the issues that build them never edit this file.
 * Diet tags and safety notes (AC-07-14, AC-07-15) are drawn from what the server sent with the pick: the user's rules,
 * the eligibility notes and the dish's hidden-ingredient risks; nothing about rules is decided here.
 */
export function TodayCard({
  pick,
  places,
  board,
}: {
  pick: TodayPickView;
  places: readonly TodayPlace[];
  board?: TodayBoard;
}) {
  const card = todayCardModel(pick, places);
  const menu = <TodayCardMenu pick={pick} place={card.place.name} board={board} />;
  // A change caption (issue 227, AC-02-36) sits where the swap line is.
  const caption = board?.captionOf?.(pick.slot, pick.dish.dishId) ?? null;
  return (
    // Cards fade in when they replace their placeholder (DESIGN 6.3 "Picks", motion 5; instant under Reduce Motion).
    <div className="transition-opacity duration-(--duration-base) ease-(--ease-standard) starting:opacity-0">
      <DishCard
        card={card}
        wideTile
        slots={{
          reason: <TodayReason pick={pick} place={card.place.name} />,
          menu,
          actions: <TodayEatThis pick={pick} menu={menu} place={card.place} />,
          swaps: (
            <>
              {caption && <CardCaptionLine caption={caption} />}
              <TodaySwaps pick={pick} board={board} />
            </>
          ),
          ...dietSlots({
            rules: pick.dietaryRules,
            notes: pick.notes,
            hiddenIngredientRisks: pick.dish.hiddenIngredientRisks,
          }),
        }}
      />
    </div>
  );
}

/** A slot whose pick has not arrived (AC-02-03): the card's shape, pulsing, with one hidden "Loading". */
export function TodayCardPlaceholder() {
  return <PlaceholderCard lines={3} />;
}
