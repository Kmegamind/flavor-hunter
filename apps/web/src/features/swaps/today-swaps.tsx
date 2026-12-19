"use client";

import { useEffect, useRef } from "react";

import type { SwapKind } from "../../engine/today/swaps";
import type { TodayPickView } from "../../server/today/picks";
import { Button, useToast } from "../../ui";
import type { TodayBoard } from "../card-menu/today-card-menu";

import { swapApi, SwapUnavailableError, type SwapApi } from "./api";

/**
 * Swap chips on a Today card (issue #84; docs/features/02-today.md AC-02-20 to AC-02-22; DESIGN 5.7 item 9).
 *
 * "Swap for something", then a row of up to 4 action chips the server offered with the pick. Tapping a chip asks the
 * server for the swap (POST /api/swaps): it chooses the dish from the user's eligible dishes, so nothing about rules
 * or ranking is decided here. The swapped-in dish goes into the card's slot with the original remembered, and the card
 * cross-fades to it. A swapped card says "Swapped: {kind}" and offers "Back to {original}"; its chips are still the
 * original's, and another chip replaces the swap (one level deep). Back (POST /api/swaps/revert) shows the pick the
 * server answers with, re-checked against the user's current rules, never the remembered copy.
 */

export interface SwapState {
  readonly swapId: string;
  readonly kind: SwapKind;
  readonly label: string;
  /** The card's original pick, as built with its chips. */
  readonly original: TodayPickView;
}

/** A card showing a swapped-in dish. */
export interface SwappedPick extends TodayPickView {
  readonly swap: SwapState;
}

export function isSwappedPick(pick: TodayPickView): pick is SwappedPick {
  return "swap" in pick && (pick as Partial<SwappedPick>).swap !== undefined;
}

export const SWAP_UNAVAILABLE = "That swap isn't available anymore.";
export const SWAP_FAILED = "Couldn't swap. Try again.";

/** Cards that should take focus when they appear (the card remounts when its dish changes). */
const focusOnMount = new WeakSet<TodayPickView>();

export function TodaySwaps({
  pick,
  board,
  api = swapApi,
}: {
  pick: TodayPickView;
  /** The Today screen's board; without it the card has no session to swap in. */
  board?: TodayBoard;
  /** Stand-in for tests. */
  api?: SwapApi;
}) {
  const toast = useToast();
  const busy = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const swap = isSwappedPick(pick) ? pick.swap : null;
  const original = swap?.original ?? pick;
  const chips = original.swaps ?? [];

  // After a swap or Back the card is a new element: keep keyboard focus on the swap controls (AC-02-32).
  useEffect(() => {
    if (!focusOnMount.has(pick)) return;
    focusOnMount.delete(pick);
    rootRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [pick]);

  async function run(action: () => Promise<void>) {
    if (busy.current || !board) return;
    busy.current = true;
    try {
      await action();
    } catch (error) {
      toast.show({ message: error instanceof SwapUnavailableError ? SWAP_UNAVAILABLE : SWAP_FAILED });
    } finally {
      busy.current = false;
    }
  }

  const choose = (kind: SwapKind, label: string) =>
    run(async () => {
      if (!board || swap?.kind === kind) return;
      const answer = await api.apply({ sessionId: board.sessionId, slot: original.slot, dishId: original.dish.dishId, kind });
      const next: SwappedPick = { ...answer.pick, swap: { swapId: answer.swapId, kind, label, original } };
      focusOnMount.add(next);
      board.replace(original.slot, next);
      if (answer.toast) toast.show({ message: answer.toast });
    });

  const back = () =>
    run(async () => {
      if (!board || !swap) return;
      const answer = await api.revert(swap.swapId);
      // The server's pick, never the remembered copy: a rule added since may have removed the original.
      const restored =
        answer.pick && answer.pick.dish.dishId === original.dish.dishId ? { ...answer.pick, swaps: original.swaps } : answer.pick;
      if (restored) focusOnMount.add(restored);
      board.replace(original.slot, restored);
    });

  if (!swap && chips.length === 0) return null;
  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      {swap ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-footnote text-label-secondary">Swapped: {swap.label.toLowerCase()}</p>
          <Button variant="plain" className="text-subheadline" onClick={back}>
            Back to {original.dish.name}
          </Button>
        </div>
      ) : (
        <p className="text-footnote text-label-secondary">Swap for something</p>
      )}
      {chips.length > 0 && (
        <div
          role="group"
          aria-label="Swap for something"
          className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none]"
        >
          {chips.map((chip) => (
            <Button
              key={chip.kind}
              variant="bordered-small"
              aria-pressed={swap ? swap.kind === chip.kind : undefined}
              onClick={() => choose(chip.kind, chip.label)}
            >
              {chip.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
