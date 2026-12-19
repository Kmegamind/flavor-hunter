"use client";

import { useEffect } from "react";

import type { TodayPickView } from "../../server/today/picks";

import { cardTemplate, requestReason, shownReason, useReasonEntry } from "./store";

/**
 * "Why this" on a Today card (issue #83; docs/features/02-today.md AC-02-18, AC-02-19, 08-ai.md AC-08-10, AC-08-14;
 * DESIGN 5.7 item 5). The template reason shows at once, built from the words the server sent with the pick and the
 * place the card shows. The card then asks for the AI reason (one call for all the cards on screen, ./store.ts) and
 * cross-fades to it when it passed the server's checks; otherwise the template stays. No loader covers the card.
 *
 * Every text the card has had stays in the same grid cell, faded out and hidden from assistive tech when it is not
 * the one shown, so the block's height only grows and the buttons below never jump up. A reported text is hidden at
 * once (`invisible`) and keeps its room for the same reason.
 */
export function TodayReason({ pick, place }: { pick: TodayPickView; place: string }) {
  const dishId = pick.dish.dishId;
  const entry = useReasonEntry(dishId);

  useEffect(() => {
    requestReason(dishId);
  }, [dishId]);

  const template = cardTemplate(pick, place, entry);
  const shown = shownReason(template, entry);
  const hidden = new Set(entry?.hidden ?? []);
  const layers = [template, entry?.ai ?? null].filter((t, i, all): t is string => !!t && all.indexOf(t) === i);
  if (layers.length === 0) return null;

  return (
    <div className="grid">
      {layers.map((text) => {
        const visible = text === shown;
        return (
          <p
            key={text}
            data-reason-layer
            aria-hidden={visible ? undefined : true}
            className={`col-start-1 row-start-1 text-body text-label transition-opacity duration-(--duration-base) ease-(--ease-standard) motion-reduce:transition-none ${
              visible ? "opacity-100" : "pointer-events-none opacity-0 select-none"
            } ${hidden.has(text) ? "invisible" : ""}`}
          >
            <span className="text-headline">Why this</span> {text}
          </p>
        );
      })}
    </div>
  );
}
