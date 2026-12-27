"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { CardSignal, CardSignalResult } from "../../server/signals/card-signals";
import type { TodayPickView } from "../../server/today/picks";
import { buttonClasses, useToast } from "../../ui";
import { pickerApi as realPickerApi, type PickerApi } from "../picker/api";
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
}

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

  /** One Undo for the toast and the caption: it runs once, clears the caption, then calls `undo`. */
  function undoOnce(captioned: TodayPickView | null, undo: () => Promise<void>): () => Promise<void> {
    let done = false;
    return async () => {
      if (done) return;
      done = true;
      const key = captioned ? keyOf(captioned) : null;
      if (key) setCaption(key, null);
      try {
        await undo();
      } catch {
        toast.show({ message: FAILED });
      }
    };
  }

  async function send(signal: CardSignal): Promise<CardSignalResult> {
    return api.send({
      signal,
      dishId: pick.dish.dishId,
      segment: pick.segment,
      slot: pick.slot,
      ...(board ? { sessionId: board.sessionId } : {}),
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
      if (replaced) board.replace(pick.slot, next);
      const undo = undoOnce(replaced ? next : null, async () => {
        if (!replaced) {
          await api.undo(answer.signalId!);
          return;
        }
        // The server's re-checked pick, never the remembered copy [safety]; null keeps the replacement (AC-02-36).
        const result = await api.undo(answer.signalId!, { slot: pick.slot, sessionId: board.sessionId });
        if (result && result.restored) board.replace(pick.slot, result.restored);
      });
      const key = next ? keyOf(next) : null;
      if (replaced && next && key) setCaption(key, { text: `Replaced ${name}`, onUndo: undo });
      toast.show({ message: NOT_FOR_ME, onUndo: undo });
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
      toast.show({ message: `${NOTED[signal]}.`, onUndo: undo });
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
      toast.show({ message: SAVED, onUndo: undo });
    });

  /**
   * Has something I don't eat, after the picker stored the skip term (AC-02-36, AC-07-18) [safety]: every slot the
   * server lists takes its new pick (null empties it). Undo keeps the skip term, so no replaced dish comes back.
   */
  const avoided = () =>
    guarded(async () => {
      const answer = await send("has_avoided");
      const replacements = board ? (answer.replacements ?? []) : [];
      let stays: TodayPickView | null = null;
      for (const { slot, pick: next } of replacements) {
        if (slot === pick.slot && next?.dish.dishId === pick.dish.dishId) stays = next;
        board?.replace(slot, next);
      }
      // The tapped card stays when the ingredient is optional in it (AC-07-12); a replaced card gets no caption.
      const replacedOwn = replacements.some((r) => r.slot === pick.slot) && stays === null;
      const captioned = replacedOwn ? null : (stays ?? pick);
      const undo = undoOnce(captioned, async () => {
        await api.undo(answer.signalId!);
      });
      const key = captioned ? keyOf(captioned) : null;
      if (key) setCaption(key, { text: NOTED.has_avoided, onUndo: undo });
      toast.show({ message: `${NOTED.has_avoided}.`, onUndo: undo });
    });

  /** Not the version I know: no answer; the card switches to the picked version (AC-02-36, AC-12-24). */
  function switchVersion(picked: Extract<PickerPick, { kind: "version" }>) {
    const switched: TodayPickView = {
      ...pick,
      dish: {
        ...pick.dish,
        dishId: picked.versionId,
        variantLabel: picked.variantLabel,
        version: { label: picked.variantLabel, note: picked.versionNote ?? null },
      },
    };
    board?.replace(pick.slot, switched);
    const undo = undoOnce(switched, async () => {
      await pickerApi.undoVersion(picked.choiceId);
      board?.replace(pick.slot, pick);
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
          api={pickerApi}
          onPicked={onPicked}
          onCancel={() => setPicker(null)}
        />
      )}
    </div>
  );
}
