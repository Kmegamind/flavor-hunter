"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useToast } from "../../ui";
import { haptic } from "../../lib/haptic";
import { hideTabBadge, showTabBadge } from "../../lib/tab-badge";
import { shareDish } from "../card-menu/share";
import { IDENTITY_SHARE_TITLE } from "../my-taste/share";

import { eatThisApi, newIdempotencyKey, type EatThisApi, type EatThisSource, type TodayCardContext } from "./api";
import { COULDNT_SAVE, COULDNT_UNDO, levelUpToastMessage, stampToastMessage } from "./stamp-toast";

/**
 * Eat this state for one screen (issue #70; 02-today.md AC-02-23 to AC-02-25, 06-passport.md AC-06-04, AC-06-05,
 * AC-06-15). `EatThisProvider` keeps, per dish, whether it is eaten today; `useEatThis` gives a button its state
 * and its action.
 *
 * - Tap: the button turns into a disabled "Eating this" at once (well inside the 1 s of AC-02-23), then the meal is
 *   saved. Only a saved meal shows the done state (Matcha fill and a checkmark, DESIGN 5.2, audit C15), the 30 ms
 *   Eat this haptic where supported (DESIGN 7, A23) and a stamp: the stamp toast with Undo for 5 s and the My Taste
 *   badge for a new stamp (AC-06-05; the new stamp's own light haptic plays when it fades in on My Taste), then
 *   "You're now a {level}." when the stamp toast closes (AC-06-15).
 * - Network failure: the button returns to "Eat this" and the toast says "Couldn't save. Try again." (AC-02-25).
 * - Idempotency (issue 193): each tap sends a fresh random key. A failed save keeps the dish's key, so the next tap
 *   ("Try again") is a retry of the same tap: if the server had saved the meal and only the answer was lost, it
 *   answers with that meal instead of logging a second one. A saved meal drops the key, so a tap after Undo is new.
 * - Undo: the meal log is undone on the server, which takes the stamp and the feedback prompt with it (both read only
 *   meals that are not undone); the button returns to "Eat this" and the level toast is dropped (AC-02-24).
 * - The rest of the local day: on mount the provider reads the meals eaten since local midnight, so a dish eaten
 *   earlier today (on this screen, another screen or another device) stays "Eating this" after a reload or a
 *   navigation. A screen the router kept hidden reads again when it shows (React Activity re-runs the effect).
 * - Before that read answers (issue 212): a tap turns the button into "Eating this" at once but waits for the read,
 *   so a dish already eaten today is not logged a second time; a failed read lets the tap through. `useEatenTodayKnown`
 *   says whether the first read has answered (a list marks itself `aria-busy` until then).
 */

type Status = "saving" | "eaten" | "undoing";
/**
 * `fresh`: the meal was saved by a tap on this screen just now, so the done state's checkmark draws on (motion 9).
 * `press`: that save was the first stamp from a new place or raised the level, so the Stamped line's mark plays
 * `stamp-press` once (motion 11, AC-06-18).
 */
type Entry = { readonly status: Status; readonly mealLogId?: string; readonly fresh?: boolean; readonly press?: boolean };

interface EatThisContextValue {
  readonly entries: ReadonlyMap<string, Entry>;
  /** False until the first read of today's meals has answered (or failed). */
  readonly known: boolean;
  eat(dish: EatThisDish, source: EatThisSource, today?: TodayCardContext): void;
}

export interface EatThisDish {
  readonly dishId: string;
  /** The shared English name, for the toast. */
  readonly name: string;
}

const EatThisContext = createContext<EatThisContextValue | null>(null);

/** The Eat this success haptic, 30 ms (DESIGN 7, audit A23), where the device supports it; silently nothing elsewhere. */
const EAT_THIS_HAPTIC_MS = 30;

function localMidnight(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Today's meals as dish id -> meal log id; anything but a list of meals counts as none. */
function eatenByDish(meals: unknown): ReadonlyMap<string, string> {
  const byDish = new Map<string, string>();
  if (!Array.isArray(meals)) return byDish;
  for (const m of meals as unknown[]) {
    const meal = m as { dishId?: unknown; mealLogId?: unknown } | null;
    if (typeof meal?.dishId === "string" && typeof meal.mealLogId === "string") byDish.set(meal.dishId, meal.mealLogId);
  }
  return byDish;
}

export function EatThisProvider({
  children,
  api = eatThisApi,
  now = () => new Date(),
}: {
  children: ReactNode;
  /** Stand-in for the Eat this routes in tests. */
  api?: EatThisApi;
  /** Stand-in for the device clock in tests. */
  now?: () => Date;
}) {
  const toast = useToast();
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(new Map());
  const entriesRef = useRef(entries);
  const [known, setKnown] = useState(false);
  // The latest read of today's meals; a tap waits for it (issue 212). Never rejects: a failed read is an empty map.
  const eatenToday = useRef<Promise<ReadonlyMap<string, string>>>(new Promise(() => {}));
  // The key of a tap whose save failed, per dish, for its retry (issue 193).
  const pendingKeys = useRef(new Map<string, string>());
  // When this screen opened, for `seconds_since_today_open`.
  const openedAt = useRef<number | null>(null);

  const put = useCallback((dishId: string, entry: Entry | null) => {
    const next = new Map(entriesRef.current);
    if (entry) next.set(dishId, entry);
    else next.delete(dishId);
    entriesRef.current = next;
    setEntries(next);
  }, []);

  useEffect(() => {
    openedAt.current = Date.now();
    let live = true;
    let read: Promise<ReadonlyMap<string, string>>;
    try {
      // Unknown today (a failed read): every button stays "Eat this"; the server still logs each tap.
      read = Promise.resolve(api.todaysMeals(localMidnight(now()))).then(eatenByDish, () => new Map());
    } catch {
      read = Promise.resolve(new Map());
    }
    eatenToday.current = read;
    void read.then((byDish) => {
      if (!live) return;
      for (const [dishId, mealLogId] of byDish) {
        if (!entriesRef.current.has(dishId)) put(dishId, { status: "eaten", mealLogId });
      }
      setKnown(true);
    });
    return () => {
      live = false;
    };
    // Once per screen, and again when a hidden screen shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const undo = useCallback(
    async (dishId: string, mealLogId: string, newStamp: boolean, levelToast: number | null) => {
      if (levelToast !== null) toast.dismiss(levelToast);
      put(dishId, { status: "undoing", mealLogId });
      try {
        await api.undo(mealLogId);
        put(dishId, null);
        if (newStamp) hideTabBadge("my-taste");
      } catch {
        put(dishId, { status: "eaten", mealLogId });
        toast.show({ message: COULDNT_UNDO });
      }
    },
    [api, put, toast],
  );

  // The level toast's Share (AC-06-15): the share sheet, or a copy and "Copied" where there is none.
  const shareLevel = useCallback(
    async (text: string) => {
      const outcome = await shareDish({ title: IDENTITY_SHARE_TITLE, text });
      if (outcome === "copied") toast.show({ message: "Copied" });
    },
    [toast],
  );

  const save = useCallback(
    (dish: EatThisDish, source: EatThisSource, today?: TodayCardContext) => {
      const idempotencyKey = pendingKeys.current.get(dish.dishId) ?? newIdempotencyKey();
      pendingKeys.current.set(dish.dishId, idempotencyKey);
      const seconds = openedAt.current === null ? 0 : Math.max(0, Math.round((Date.now() - openedAt.current) / 1000));
      api
        .eat({
          dishId: dish.dishId,
          source,
          ...(today ? { today: { ...today, secondsSinceTodayOpen: seconds } } : {}),
          idempotencyKey,
        })
        .then(
          (r) => {
            pendingKeys.current.delete(dish.dishId);
            put(dish.dishId, {
              status: "eaten",
              mealLogId: r.mealLogId,
              fresh: true,
              press: r.firstForPlace || r.levelUp !== null,
            });
            haptic(EAT_THIS_HAPTIC_MS);
            if (r.newStamp) showTabBadge("my-taste");
            let levelToast: number | null = null;
            toast.show({
              message: stampToastMessage(r, dish.name),
              onUndo: () => void undo(dish.dishId, r.mealLogId, r.newStamp, levelToast),
            });
            if (r.levelUp) {
              const shareText = r.levelUp.shareText;
              levelToast = toast.show({
                message: levelUpToastMessage(r.levelUp.name),
                // Share sends only the identity-card text the server built (AC-06-15, AC-05-04, AC-09-10).
                ...(typeof shareText === "string" && shareText !== ""
                  ? { onUndo: () => void shareLevel(shareText), undoLabel: "Share" }
                  : {}),
              });
            }
          },
          () => {
            put(dish.dishId, null);
            toast.show({ message: COULDNT_SAVE });
          },
        );
    },
    [api, put, toast, undo, shareLevel],
  );

  const eat = useCallback(
    (dish: EatThisDish, source: EatThisSource, today?: TodayCardContext) => {
      if (entriesRef.current.has(dish.dishId)) return;
      put(dish.dishId, { status: "saving" });
      void eatenToday.current.then((byDish) => {
        const earlier = byDish.get(dish.dishId);
        if (earlier !== undefined) {
          // Already eaten today (seen once the read answered): nothing to log, the button stays "Eating this".
          put(dish.dishId, { status: "eaten", mealLogId: earlier });
          return;
        }
        save(dish, source, today);
      });
    },
    [put, save],
  );

  const value = useMemo(() => ({ entries, known, eat }), [entries, known, eat]);
  return <EatThisContext.Provider value={value}>{children}</EatThisContext.Provider>;
}

/** Whether the first read of today's meals has answered; true outside an EatThisProvider (nothing to wait for). */
export function useEatenTodayKnown(): boolean {
  return useContext(EatThisContext)?.known ?? true;
}

/**
 * The button state of one dish: `eating` is true while saving, once eaten today, and while an undo runs; `done` only
 * once the meal is saved (or was eaten earlier today), for the Matcha done state (DESIGN 5.2) and the Today card's
 * Stamped line (AC-02-35); `justSaved` only when that done state came from a tap on this screen, for the checkmark
 * draw-on (DESIGN 7 motion 9): a dish read back as eaten earlier today shows the check complete.
 */
export function useEatThis(dish: EatThisDish, source: EatThisSource, today?: TodayCardContext) {
  const ctx = useContext(EatThisContext);
  if (!ctx) throw new Error("useEatThis() must be used inside an <EatThisProvider>.");
  const entry = ctx.entries.get(dish.dishId);
  return {
    eating: entry !== undefined,
    done: entry !== undefined && entry.status !== "saving",
    justSaved: entry?.status === "eaten" && entry.fresh === true,
    /** The saved tap was a first stamp from a new place or a level-up: the Stamped line's mark presses once. */
    press: entry?.status === "eaten" && entry.fresh === true && entry.press === true,
    eat: () => ctx.eat(dish, source, today),
  };
}
