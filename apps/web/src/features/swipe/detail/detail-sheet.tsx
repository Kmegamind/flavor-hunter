"use client";

import { useId } from "react";

import { DishCard } from "../../dish-card/dish-card";
import { OriginSection } from "../../dish-card/origin";
import { useEatThis } from "../../eat-this/eat-this-state";
import { Button, Sheet } from "../../../ui";
import { ACTION_OF, type SwipeChoice } from "../gesture";
import { swipeCardSlots } from "../stack/card-slots";
import { CraveCapsule, SwipeButtons } from "../stack/swipe-stack";
import type { SwipeDeckCard, WhatGoesIn, WhatGoesInItem } from "../stack/types";

/**
 * The Swipe detail sheet (issue #81; docs/features/03-swipe.md AC-03-15, AC-03-16; DESIGN 5.7 "Dish detail sheet",
 * 6.5 "Detail"). A medium-detent sheet with the card at full length (no description clamp), its diet tags and safety
 * notes (from the eligibility result, as on the deck), the "Origin" block when the dish has one (option B,
 * src/features/dish-card/origin.tsx), "What goes in" grouped as base / main / finish, the four answer buttons (Crave,
 * then the row; issue 248) and a plain "I'm eating this now".
 *
 * Every action here is the card's swipe with input `sheet`: the screen closes the sheet and records it. "I'm eating
 * this now" records the card's `eat` action (strong positive) and, once saved, runs the shared Eat this flow
 * (src/features/eat-this/: meal log, stamp, toast with Undo, later feedback prompt). A dish already eaten today shows
 * the Eat this done state (Matcha fill, a checkmark and "Eating this"; DESIGN 5.2, audit C15), as the Eat this button
 * does.
 */

const GROUPS: readonly { key: keyof WhatGoesIn; label: string }[] = [
  { key: "base", label: "Base" },
  { key: "main", label: "Main" },
  { key: "finish", label: "Finish" },
];

const itemText = (item: WhatGoesInItem) => (item.optional ? `${item.name} (optional)` : item.name);

function WhatGoesInSection({ groups }: { groups: WhatGoesIn }) {
  const headingId = useId();
  const shown = GROUPS.filter((g) => groups[g.key].length > 0);
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="px-1 text-headline text-label">
        What goes in
      </h3>
      <div className="flex flex-col overflow-hidden rounded-card bg-surface-inset">
        {shown.map((g) => (
          <GroupRow key={g.key} label={g.label} items={groups[g.key]} />
        ))}
      </div>
    </section>
  );
}

function GroupRow({ label, items }: { label: string; items: readonly WhatGoesInItem[] }) {
  const labelId = useId();
  return (
    <div className="flex gap-3 border-b-(length:--spacing-hairline) border-separator px-4 py-3 last:border-b-0">
      <span id={labelId} className="w-14 shrink-0 text-subheadline text-label-secondary">
        {label}
      </span>
      <ul aria-labelledby={labelId} className="flex min-w-0 flex-1 flex-wrap text-body text-label">
        {items.map((item, i) => (
          <li key={item.name}>
            {itemText(item)}
            {i < items.length - 1 && <span aria-hidden="true">,&nbsp;</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export type DetailAction = SwipeChoice | "eat";

export function SwipeDetailSheet({
  card,
  onClose,
  onAction,
}: {
  /** The card whose details are open, or null when the sheet is closed. */
  card: SwipeDeckCard | null;
  onClose: () => void;
  /**
   * The card's action from the sheet. Resolves true when it was saved; for `eat`, the sheet then runs Eat this.
   */
  onAction: (action: DetailAction) => Promise<boolean>;
}) {
  return (
    <Sheet open={card !== null} onClose={onClose} title={card?.card.name ?? ""} done>
      {card && <DetailBody card={card} onAction={onAction} />}
    </Sheet>
  );
}

function DetailBody({ card, onAction }: { card: SwipeDeckCard; onAction: (action: DetailAction) => Promise<boolean> }) {
  const { eating, done, eat } = useEatThis({ dishId: card.dishId, name: card.card.name }, "swipe");
  const eatNow = async () => {
    if (eating) return;
    // `eat` stays valid after the sheet closes: the Eat this state lives on the screen, above the sheet.
    if (await onAction("eat")) eat();
  };
  return (
    <div className="flex flex-col gap-4">
      {/* The card at full length: the deck's 3-line description clamp is lifted here (DESIGN 5.7). */}
      <div
        data-slot="detail"
        className="[&_[data-part]:empty]:hidden [&_[data-part=description]]:line-clamp-none"
      >
        <DishCard card={card.card} slots={swipeCardSlots(card)} />
      </div>
      {/* Origin (owner decision 2026-12-20, option B): only for a non-traditional kind or a dish with a story. */}
      <OriginSection
        origin={{
          place: card.card.place,
          originKind: card.card.originKind ?? null,
          inspiredBy: card.card.inspiredBy ?? [],
          originStory: card.card.originStory ?? null,
        }}
      />
      <WhatGoesInSection groups={card.whatGoesIn} />
      {/* The actions stay in reach at the sheet's bottom edge (over its padding) while the card scrolls behind them. */}
      <div className="sticky -bottom-4 -mx-4 -mb-4 flex flex-col items-center border-t-(length:--spacing-hairline) border-separator bg-surface px-4 pb-4">
        {/*
         * The four answers (AC-03-15; issue 248): the row, then Crave on one line with "I'm eating this now", so the
         * footer stays short and more of the card shows at the first detent.
         */}
        <SwipeButtons onChoose={(direction) => void onAction(ACTION_OF[direction])} />
        <div className="flex items-center justify-center gap-4">
          <button
            type="button"
            onClick={() => void onAction(ACTION_OF.up)}
            className="flex min-h-touch min-w-touch items-center justify-center"
          >
            <CraveCapsule />
          </button>
          <Button variant="plain" disabled={eating} done={done} onClick={() => void eatNow()}>
            {eating ? "Eating this" : "I'm eating this now"}
          </Button>
        </div>
      </div>
    </div>
  );
}
