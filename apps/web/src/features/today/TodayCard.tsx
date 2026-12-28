"use client";

import type { TodayPickView } from "../../server/today/picks";
import { PlaceholderCard } from "../../ui";
import { MenuCaptionLine, useMenuCaption } from "../card-menu/captions";
import { TodayCardMenu, type TodayBoard } from "../card-menu/today-card-menu";
import { dietSlots } from "../diet-tags/diet-tags";
import { DishCard } from "../dish-card/dish-card";
import { EatThisButton } from "../eat-this/eat-this-button";
import { TodayEatThis, todayContextOf } from "../eat-this/today-eat-this";
import { FlipCard } from "../recipe/card-flip";
import { RecipeBack } from "../recipe/recipe-back";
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
  const caption = useMenuCaption(board?.sessionId, pick);
  const dish = { dishId: pick.dish.dishId, name: pick.dish.name };
  return (
    // Cards fade in when they replace their placeholder (DESIGN 6.3 "Picks", motion 5; instant under Reduce Motion).
    <div className="transition-opacity duration-(--duration-base) ease-(--ease-standard) starting:opacity-0">
      {/* Recipe turns the card to its recipe back in place (issue 254, DESIGN 5.7a, AC-02-29, AC-08-25). */}
      <FlipCard
        front={
          <DishCard
            card={card}
            wideTile
            slots={{
              reason: <TodayReason pick={pick} place={card.place.name} />,
              menu,
              actions: <TodayEatThis pick={pick} menu={menu} place={card.place} />,
              // A card menu change caption takes the swap line's place while it shows (DESIGN 5.7 item 10).
              swaps: caption ? <MenuCaptionLine caption={caption} /> : <TodaySwaps pick={pick} board={board} />,
              ...dietSlots({
                rules: pick.dietaryRules,
                notes: pick.notes,
                hiddenIngredientRisks: pick.dish.hiddenIngredientRisks,
              }),
            }}
          />
        }
        back={(controls) => (
          <RecipeBack
            dish={dish}
            headingRef={controls.headingRef}
            style={controls.style}
            eatThisStyle={controls.eatThisStyle}
            onDone={controls.turnToFront}
            eatThis={<EatThisButton className="flex-1" dish={dish} source="today" today={todayContextOf(pick)} />}
          />
        )}
      />
    </div>
  );
}

/** A slot whose pick has not arrived (AC-02-03): the card's shape, pulsing, with one hidden "Loading". */
export function TodayCardPlaceholder() {
  return <PlaceholderCard lines={3} />;
}
