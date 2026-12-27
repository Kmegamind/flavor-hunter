"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

import type { TodayPickView } from "../../server/today/picks";
import { Button } from "../../ui";

/**
 * The card menu's change captions (DESIGN 5.7 item 10; docs/features/02-today.md AC-02-36): "Replaced {old dish} ·
 * Undo" and "Noted: {chip} · Undo" on the card, in the swap line's place, so the user does not depend on the 5 s toast.
 * A caption belongs to one card: the Today session, the slot and the dish shown there. It goes with its Undo, when the
 * card's dish changes, and when picks refresh or the user leaves Today (the provider lives on the Today screen).
 * Without a provider the menu shows toasts only.
 */

export interface MenuCaption {
  readonly text: string;
  readonly onUndo: () => void;
}

interface CaptionStore {
  get(key: string): MenuCaption | undefined;
  set(key: string, caption: MenuCaption | null): void;
}

const Captions = createContext<CaptionStore | null>(null);

/** The key of one card's caption. */
export const captionKey = (sessionId: string, slot: number, dishId: string) => `${sessionId}|${slot}|${dishId}`;

/** `resetKey`: a new value (picks loaded or refreshed) drops every caption (issue 227: captions stay until refresh). */
export function MenuCaptionProvider({ children, resetKey = 0 }: { children: ReactNode; resetKey?: number }) {
  const [captions, setCaptions] = useState<ReadonlyMap<string, MenuCaption>>(new Map());
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setCaptions(new Map());
  }
  const set = useCallback((key: string, caption: MenuCaption | null) => {
    setCaptions((current) => {
      const next = new Map(current);
      next.delete(key);
      if (caption) {
        // One caption per card slot: a later caption in the slot replaces the earlier one (issue 227, AC-02-36).
        const slot = key.slice(0, key.lastIndexOf("|") + 1);
        for (const k of [...next.keys()]) if (k.startsWith(slot)) next.delete(k);
        next.set(key, caption);
      }
      return next;
    });
  }, []);
  const store = useMemo<CaptionStore>(() => ({ get: (key) => captions.get(key), set }), [captions, set]);
  return <Captions.Provider value={store}>{children}</Captions.Provider>;
}

/** Sets or clears a card's caption; a no-op without a provider. */
export function useSetMenuCaption(): (key: string, caption: MenuCaption | null) => void {
  const store = useContext(Captions);
  return store ? store.set : () => {};
}

/** The caption line of a card, or null when it has none. */
export function useMenuCaption(sessionId: string | undefined, pick: TodayPickView): MenuCaption | null {
  const store = useContext(Captions);
  if (!store || sessionId === undefined) return null;
  return store.get(captionKey(sessionId, pick.slot, pick.dish.dishId)) ?? null;
}

/** The caption line: footnote secondary text and a plain Undo button (DESIGN 5.7 item 10). */
export function MenuCaptionLine({ caption }: { caption: MenuCaption }) {
  return (
    <div className="flex items-center justify-between gap-2 transition-opacity duration-(--duration-base) ease-(--ease-standard) starting:opacity-0">
      <p className="text-footnote text-label-secondary">{caption.text}</p>
      <Button variant="plain" className="text-subheadline" onClick={caption.onUndo}>
        Undo
      </Button>
    </div>
  );
}
