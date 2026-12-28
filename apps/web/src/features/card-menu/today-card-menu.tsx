"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import type { CardSignal, CardSignalResult } from "../../server/signals/card-signals";
import type { TodayPickView } from "../../server/today/picks";
import { buttonClasses, useToast } from "../../ui";
import { pickerApi as realPickerApi, versionName, type PickerApi } from "../picker/api";
import { DishPicker, type PickerMode, type PickerPick } from "../picker/dish-picker";
import { useReportReason } from "../reasons/store";

import { cardSignalApi, type CardSignalApi } from "./api";
import { captionKey, useSetMenuCaption } from "./captions";
import { shareDish, sharePayload } from "./share";

/**
 * The Today card's ⋯ menu on the shared answer scale (issues 71 and 251; docs/features/02-today.md AC-02-26 to
 * AC-02-28, AC-02-36, AC-02-42, AC-02-43; 04-feedback.md AC-04-10, AC-04-11; DESIGN 5.10). Groups: [Not for me] ·
 * [Too spicy, Too sweet, Has something I don't eat, Not the version I know] · [Save to Want to eat, Share] · [Report
 * this reason].
 *
 * Answers are stored through POST /api/signals and confirmed by a toast with Undo (PRD rule 4); the card also shows a
 * change caption with its own Undo (./captions.tsx, DESIGN 5.7 item 10). Nothing is ranked or filtered here: the
 * server sends every replacement (Not for me: the card's; Has something I don't eat: every shown slot the new skip
 * term changed, AC-07-18), each from the shared eligibility function. The two picker chips open the shared picker
 * first (DESIGN 5.9a, AC-12-05); cancelling it records and shows nothing. "Not the version I know" stores only the
 * version choice (the picker route) and switches the card to the picked version. Share sends the dish name and place
 * only (./share.ts). "Report this reason" hides the card's reason and stores it for review (src/features/reasons/).
 *
 * Undo of Not for me sends the card's slot and session and shows the dish the server answers (`restored`, re-checked
 * against the user's rules now, issue 227), never the remembered copy [safety]; when the server answers null the
 * replacement stays and the caption goes.
 */

import { MY_RULES_HREF } from "../../lib/routes";

export { MY_RULES_HREF };

/** What the menu may change on the Today screen: the pick in one slot (null empties it). */
export interface TodayBoard {
  readonly sessionId: string;
  replace(slot: number, pick: TodayPickView | null): void;
  /** Every card as the screen shows it now, both segments, after swaps and version switches (sent as `shown`). */
  shown?(): readonly { readonly slot: number; readonly dishId: string }[];
  /** Loads Today's picks again, as Refresh picks does. */
  reload?(): void;
  /** Says a change no toast says in the screen's polite live region (DESIGN 8). */
  announce?(message: string): void;
}

/**
 * Picks whose card takes focus when it mounts or changes (WCAG 2.4.3, DESIGN 8): the card now in a slot after a
 * version pick, Not for me or an Undo, so focus never falls back to the page (as ../swaps/today-swaps.tsx does).
 */
const focusOnMount = new WeakSet<TodayPickView>();

type Item =
  | { kind: "signal"; signal: CardSignal; label: string }
  | { kind: "picker"; mode: PickerMode; label: string }
  | { kind: "share"; label: string }
  | { kind: "report"; label: string };

const GROUPS: readonly (readonly Item[])[] = [
  [{ kind: "signal", signal: "not_for_me", label: "Not for me" }],
  [
    { kind: "signal", signal: "too_spicy", label: "Too spicy" },
    { kind: "signal", signal: "too_sweet", label: "Too sweet" },
    { kind: "picker", mode: "ingredient", label: "Has something I don't eat" },
    { kind: "picker", mode: "version", label: "Not the version I know" },
  ],
  [
    { kind: "signal", signal: "save", label: "Save to Want to eat" },
    { kind: "share", label: "Share" },
  ],
  [{ kind: "report", label: "Report this reason" }],
];

const NOT_FOR_ME = "Got it. We'll show fewer dishes like this.";
const NOTED: Readonly<Record<"too_spicy" | "too_sweet" | "has_avoided" | "other_version", string>> = {
  too_spicy: "Noted: too spicy",
  too_sweet: "Noted: too sweet",
  has_avoided: "Noted: has something I don't eat",
  other_version: "Noted: not the version I know",
};
const SAVED = "Saved to Want to eat.";
const ALREADY: Readonly<Record<"want_to_eat" | "liked", string>> = {
  want_to_eat: "Already in Want to eat.",
  liked: "Already in Liked.",
};
const FAILED = "Couldn't save. Try again.";
/** A failed Undo (AC-02-44, DESIGN 6.3; the same copy as Swipe's AC-03-38 and Feedback's). */
const COULDNT_UNDO = "Couldn't undo. Try again.";

/** An Undo action; `toastId` is the toast that offers it now, dismissed when the caption's Undo runs it. */
type UndoRun = (() => Promise<void>) & { toastId?: number };

/** 8 rows of 44 px and 3 gaps of 8 px: open above the button when this does not fit below it. */
const MENU_HEIGHT_PX = 8 * 44 + 3 * 8 + 16;

export interface TodayCardMenuProps {
  readonly pick: TodayPickView;
  /** The card's place name (places table, or the cuisine region), for Share. */
  readonly place: string;
  /** The Today screen's board; without it answers are still stored but the cards stay as they are. */
  readonly board?: TodayBoard;
  /** Stand-ins for tests. */
  readonly api?: CardSignalApi;
  readonly pickerApi?: PickerApi;
}

export function TodayCardMenu({ pick, place, board, api = cardSignalApi, pickerApi = realPickerApi }: TodayCardMenuProps) {
  const toast = useToast();
  const setCaption = useSetMenuCaption();
  const reportReason = useReportReason(pick, place);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [picker, setPicker] = useState<PickerMode | null>(null);
  const busy = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const name = pick.dish.name;

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);

  useLayoutEffect(() => {
    if (open) items()[0]?.focus();
  }, [open]);

  // The card that now holds the slot after a change takes focus on its ⋯ button (see focusOnMount).
  useEffect(() => {
    if (!focusOnMount.has(pick)) return;
    focusOnMount.delete(pick);
    buttonRef.current?.focus();
  }, [pick]);

  /** Puts `next` in the slot and moves focus to its card. */
  function putInSlot(slot: number, next: TodayPickView | null) {
    if (next) focusOnMount.add(next);
    board?.replace(slot, next);
  }

  // The version picker writes the choice with the card's slot, segment and session; the server answers the picked
  // version's card (AC-02-36), kept here until the picker hands the pick back.
  const versionCard = useRef<TodayPickView | null>(null);
  const sessionId = board?.sessionId;
  const cardPickerApi = useMemo<PickerApi>(
    () => ({
      ...pickerApi,
      async pickVersion(versionId, pickedVersionId) {
        versionCard.current = null;
        if (sessionId === undefined) return pickerApi.pickVersion(versionId, pickedVersionId);
        const answer = await pickerApi.pickVersion(versionId, pickedVersionId, {
          slot: pick.slot,
          segment: pick.segment,
          sessionId,
        });
        versionCard.current = answer.pick ?? null;
        return answer;
      },
    }),
    [pickerApi, pick.slot, pick.segment, sessionId],
  );

  // A tap anywhere else closes the menu (no scrim, DESIGN 5.10).
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  function toggle() {
    if (!open) {
      const rect = buttonRef.current?.getBoundingClientRect();
      setAbove(!!rect && rect.bottom + MENU_HEIGHT_PX > window.innerHeight && rect.top > MENU_HEIGHT_PX);
    }
    setOpen((o) => !o);
  }

  function close(focusButton = true) {
    setOpen(false);
    if (focusButton) buttonRef.current?.focus();
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (i: number) => list[(i + list.length) % list.length]?.focus();
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Escape") close();
    else if (event.key === "Tab") close(false);
    else return;
    event.preventDefault();
  }

  /** The caption key of the card a pick shows in this slot, or null without a board. */
  const keyOf = (shown: TodayPickView) => (board ? captionKey(board.sessionId, shown.slot, shown.dish.dishId) : null);

  /**
   * One Undo for the toast and the caption (PRD rule 4): it runs until it succeeds once, then clears the caption. When
   * the request fails (AC-02-44, DESIGN 6.3 "Undo failed"), the card and its caption stay as they are, the caption's
   * Undo keeps working, and the toast "Couldn't undo. Try again." offers "Try again", which re-sends the same Undo. A
   * retry the server answers as already undone is a success. A tap while a request is in flight is ignored. When the
   * card stays and the caption's Undo had focus, focus goes back to the card's ⋯ button (a replaced card takes it on
   * mount).
   */
  function undoOnce(captioned: TodayPickView | null, undo: () => Promise<void>): UndoRun {
    let done = false;
    let running = false;
    const run: UndoRun = async (): Promise<void> => {
      if (done || running) return;
      running = true;
      // The toast that offered this Undo (or its failure toast) gives way, so a failure shows at once (DESIGN 5.11).
      if (run.toastId !== undefined) toast.dismiss(run.toastId);
      const key = captioned ? keyOf(captioned) : null;
      const card = buttonRef.current?.closest("article") ?? null;
      const hadFocus = card?.contains(document.activeElement) ?? false;
      try {
        await undo();
        done = true;
      } catch {
        run.toastId = toast.show({ message: COULDNT_UNDO, undoLabel: "Try again", onUndo: run });
        // DESIGN 6.3: the toast button that was pressed is gone, so focus moves to the card's ⋯ button (the shown
        // card's, which for a replaced card is the replacement's). The caption's Undo is still there: it keeps focus.
        const active = document.activeElement;
        const kept = active !== null && active !== document.body && active.isConnected && active.closest("article");
        if (!kept) focusMore(captioned ?? pick);
        return;
      } finally {
        running = false;
      }
      if (key) setCaption(key, null);
      const lost = document.activeElement === null || document.activeElement === document.body;
      if ((hadFocus || lost) && buttonRef.current?.isConnected) buttonRef.current.focus();
    };
    return run;
  }

  /** Focuses the ⋯ button of the card showing `shown`: this menu's own when it is still mounted, else the one by name. */
  function focusMore(shown: TodayPickView) {
    if (buttonRef.current?.isConnected && shown === pick) {
      buttonRef.current.focus();
      return;
    }
    const label = `More for ${shown.dish.name}`;
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${CSS.escape(label)}"]`);
    (button ?? (buttonRef.current?.isConnected ? buttonRef.current : null))?.focus();
  }

  async function send(signal: CardSignal): Promise<CardSignalResult> {
    const shown = board?.shown?.();
    return api.send({
      signal,
      dishId: pick.dish.dishId,
      segment: pick.segment,
      slot: pick.slot,
      ...(board ? { sessionId: board.sessionId } : {}),
      ...(shown ? { shown } : {}),
    });
  }

  async function guarded(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    try {
      await action();
    } catch {
      toast.show({ message: FAILED });
    } finally {
      busy.current = false;
    }
  }

  /** Not for me (AC-02-27, AC-02-36, AC-02-43, AC-04-11). */
  const notForMe = () =>
    guarded(async () => {
      const answer = await send("not_for_me");
      const replaced = board !== undefined && answer.replacement !== undefined;
      const next = answer.replacement ?? null;
      if (replaced) putInSlot(pick.slot, next);
      const undo = undoOnce(replaced ? next : null, async () => {
        if (!replaced) {
          await api.undo(answer.signalId!);
          return;
        }
        // The server's re-checked pick, never the remembered copy [safety]; null keeps the replacement (AC-02-36).
        const result = await api.undo(answer.signalId!, { slot: pick.slot, sessionId: board.sessionId });
        if (result && result.restored) {
          putInSlot(pick.slot, result.restored);
          board.announce?.(`${result.restored.dish.name} is back.`);
        }
      });
      const key = next ? keyOf(next) : null;
      if (replaced && next && key) setCaption(key, { text: `Replaced ${name}`, onUndo: undo });
      undo.toastId = toast.show({ message: NOT_FOR_ME, onUndo: undo });
    });

  /** Too spicy and Too sweet: the card stays (AC-02-36, AC-04-10). */
  const reason = (signal: "too_spicy" | "too_sweet") =>
    guarded(async () => {
      const answer = await send(signal);
      const undo = undoOnce(pick, async () => {
        await api.undo(answer.signalId!);
      });
      const key = keyOf(pick);
      if (key) setCaption(key, { text: NOTED[signal], onUndo: undo });
      undo.toastId = toast.show({ message: `${NOTED[signal]}.`, onUndo: undo });
    });

  /** Save to Want to eat (AC-02-42). */
  const save = () =>
    guarded(async () => {
      const answer = await send("save");
      if (answer.already) {
        toast.show({ message: ALREADY[answer.already] });
        return;
      }
      const undo = undoOnce(null, async () => {
        await api.undo(answer.signalId!);
      });
      undo.toastId = toast.show({ message: SAVED, onUndo: undo });
    });

  /**
   * Has something I don't eat, after the picker stored the skip term (AC-02-36, AC-07-18) [safety]: every slot the
   * server lists takes its new pick (null empties it). Undo keeps the skip term, so no replaced dish comes back.
   */
  const avoided = () =>
    guarded(async () => {
      let answer: CardSignalResult;
      try {
        answer = await send("has_avoided");
      } catch (error) {
        // The skip term is already stored: cards on screen may break it now, so Today loads the server's board again
        // (AC-02-36, AC-07-18) [safety].
        board?.reload?.();
        throw error;
      }
      const replacements = board ? (answer.replacements ?? []) : [];
      let stays: TodayPickView | null = null;
      for (const { slot, pick: next } of replacements) {
        if (slot === pick.slot && next?.dish.dishId === pick.dish.dishId) stays = next;
        if (slot === pick.slot) putInSlot(slot, next);
        else board?.replace(slot, next);
      }
      // The tapped card stays when the ingredient is optional in it (AC-07-12); a replaced card gets no caption.
      const replacedOwn = replacements.some((r) => r.slot === pick.slot) && stays === null;
      const captioned = replacedOwn ? null : (stays ?? pick);
      const undo = undoOnce(captioned, async () => {
        await api.undo(answer.signalId!);
      });
      const key = captioned ? keyOf(captioned) : null;
      if (key) setCaption(key, { text: NOTED.has_avoided, onUndo: undo });
      undo.toastId = toast.show({ message: `${NOTED.has_avoided}.`, onUndo: undo });
    });

  /**
   * Not the version I know: no answer; the card switches to the picked version (AC-02-36, AC-12-24), shown exactly as
   * the server built it from the shared eligibility function: its own notes, hidden-ingredient risks and diet tags
   * (AC-07-04, AC-07-12, AC-07-15) [safety]. Without that card the screen keeps the old one.
   */
  function switchVersion(picked: Extract<PickerPick, { kind: "version" }>) {
    const switched = versionCard.current;
    versionCard.current = null;
    if (!switched || switched.dish.dishId !== picked.versionId) {
      // The choice is stored; the card stays as it is until picks load again, with its Undo.
      const undo = undoOnce(pick, async () => {
        await pickerApi.undoVersion(picked.choiceId);
      });
      const key = keyOf(pick);
      if (key) setCaption(key, { text: NOTED.other_version, onUndo: undo });
      board?.announce?.(`${NOTED.other_version}.`);
      return;
    }
    putInSlot(pick.slot, switched);
    board?.announce?.(`${NOTED.other_version}. Showing ${versionName(picked)}.`);
    // Undo shows only the server's re-checked card of the old version, never the remembered `pick` [safety]: a rule
    // added since the switch can exclude it (AC-02-36, AC-07-17, AC-07-18). On null the switched version stays.
    const undo = undoOnce(switched, async () => {
      const answer =
        sessionId === undefined
          ? undefined
          : await pickerApi.undoVersion(picked.choiceId, {
              versionId: pick.dish.dishId,
              slot: pick.slot,
              segment: pick.segment,
              sessionId,
            });
      const back = answer ? answer.pick : null;
      if (back) {
        putInSlot(pick.slot, back);
        board?.announce?.(`${back.dish.name} is back.`);
        return;
      }
      // A fresh copy of the same server card, so the card that stays takes focus on its ⋯ button again.
      putInSlot(pick.slot, { ...switched });
      board?.announce?.(`${name} no longer fits your rules, so ${switched.dish.name} stays.`);
    });
    const key = keyOf(switched);
    if (key) setCaption(key, { text: NOTED.other_version, onUndo: undo });
  }

  function onPicked(picked: PickerPick) {
    setPicker(null);
    if (picked.kind === "ingredient") void avoided();
    else switchVersion(picked);
  }

  async function share() {
    const result = await shareDish(sharePayload({ name, place, description: "" }));
    if (result === "copied") toast.show({ message: "Copied" });
    if (result === "failed") toast.show({ message: "Couldn't share. Try again." });
  }

  function choose(item: Item) {
    close();
    if (item.kind === "signal") {
      if (item.signal === "not_for_me") void notForMe();
      else if (item.signal === "save") void save();
      else if (item.signal === "too_spicy" || item.signal === "too_sweet") void reason(item.signal);
    } else if (item.kind === "picker") setPicker(item.mode);
    else if (item.kind === "share") void share();
    else reportReason(); // issue #83, AC-08-14
  }

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`More for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
        className={buttonClasses("circle")}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Actions for ${name}`}
          onKeyDown={onMenuKey}
          className={`absolute right-0 z-30 flex w-menu flex-col gap-2 rounded-card bg-fill shadow-float transition-[opacity,scale] duration-(--duration-base) ease-(--ease-standard) starting:scale-90 starting:opacity-0 motion-reduce:starting:scale-100 ${
            above ? "bottom-full mb-2 origin-bottom-right" : "top-full mt-2 origin-top-right"
          }`}
        >
          {GROUPS.map((group, g) => (
            <div
              key={g}
              role="group"
              className="flex flex-col divide-y divide-separator overflow-hidden rounded-card bg-surface"
            >
              {group.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => choose(item)}
                  className={`flex min-h-touch items-center px-4 text-left text-body focus-visible:bg-fill focus-visible:outline-none active:bg-fill ${
                    item.kind === "signal" && item.signal === "not_for_me" ? "text-destructive" : "text-label"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {picker && (
        <DishPicker
          mode={picker}
          versionId={pick.dish.dishId}
          api={cardPickerApi}
          onPicked={onPicked}
          onCancel={() => setPicker(null)}
        />
      )}
    </div>
  );
}
