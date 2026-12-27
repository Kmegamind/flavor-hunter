"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { CardSignal } from "../../server/signals/card-signals";
import type { TodayPickView } from "../../server/today/picks";
import { Button, buttonClasses, useToast } from "../../ui";
import { pickerApi as fetchPickerApi, type PickerApi } from "../picker/api";
import { DishPicker, type PickerMode, type PickerPick } from "../picker/dish-picker";
import { useReportReason } from "../reasons/store";

import { cardSignalApi, type CardSignalApi } from "./api";
import { shareDish, sharePayload } from "./share";

/**
 * The Today card's ⋯ menu (issue #71; docs/features/02-today.md AC-02-26 to AC-02-28, AC-02-36, 04-feedback.md
 * AC-04-10, AC-04-11, AC-04-13; DESIGN 5.10). Groups: [Not for me] · [Too spicy, Too sweet, Has something I don't
 * eat, Not the version I know, Too mild, Too heavy] · [Save for later, Share] · [Report this reason]. Too sweet and the
 * two picker chips are the minimum issue 227 needs from the shared reason chips (issue 251 owns the rest of AC-02-26).
 *
 * Change captions (issue 227, AC-02-36): Not for me puts "Replaced {old dish} · Undo" on the replacement card; Too
 * spicy and Too sweet keep the card with "Noted: {chip} · Undo". The caption lives on the board (one per card, until
 * picks refresh) and its Undo is the toast's Undo: one undo, whichever is tapped. Undo of Not for me shows the dish
 * the server answers (`restored`, re-checked against the user's rules now), never the remembered copy [safety]; when
 * the server answers null the replacement stays and the caption goes.
 *
 * The picker chips open the shared picker (12, AC-12-05); Cancel records and shows nothing. A confirmed ingredient is
 * written to the skip terms by the picker and the picks are refreshed, so every shown pick goes through the shared
 * eligibility function again (AC-07-18) [safety]; a confirmed version is stored as the version choice with a toast
 * whose Undo clears it. (The card-level outcomes of AC-02-36 for these two chips belong to issue 251.)
 *
 * Every signal action is stored through POST /api/signals and confirmed by a toast with Undo (PRD rule 4). Too
 * spicy / mild / heavy keep the card; Not for me swaps in the replacement the server sends (the next best eligible
 * dish in the same segment, Taste of home guarantee kept; nothing is ranked or filtered here) and Undo puts the dish
 * back. Too mild at the user's heat ceiling is followed by a "Want more heat?" toast whose action opens My rules.
 * Share sends the dish name, place and description only (./share.ts). "Report this reason" hides the card's reason
 * and stores it for review (src/features/reasons/, issue #83).
 */

import { MY_RULES_HREF } from "../../lib/routes";

export { MY_RULES_HREF };

/** A change caption on a Today card (issue 227, AC-02-36): "Replaced {dish}" or "Noted: {chip}", with Undo. */
export interface CardCaption {
  readonly text: string;
  readonly onUndo: () => void;
}

/** What the menu may change on the Today screen: the card in its own slot (Not for me and its Undo), its caption. */
export interface TodayBoard {
  readonly sessionId: string;
  replace(slot: number, pick: TodayPickView | null): void;
  /** Sets (or with null clears) the caption of the card showing `dishId` in `slot`; a later caption replaces it. */
  setCaption?(slot: number, dishId: string, caption: CardCaption | null): void;
  /** The caption of the card showing `dishId` in `slot`, if any. */
  captionOf?(slot: number, dishId: string): CardCaption | null;
  /** Asks for new picks, as "Refresh picks" does. */
  refresh?(): void;
}

type SignalItem = { kind: "signal"; signal: CardSignal; label: string };
type PickerItem = { kind: "picker"; mode: PickerMode; label: string };
type Item = SignalItem | PickerItem | { kind: "share"; label: string } | { kind: "report"; label: string };

const GROUPS: readonly (readonly Item[])[] = [
  [{ kind: "signal", signal: "not_for_me", label: "Not for me" }],
  [
    { kind: "signal", signal: "too_spicy", label: "Too spicy" },
    { kind: "signal", signal: "too_sweet", label: "Too sweet" },
    { kind: "picker", mode: "ingredient", label: "Has something I don't eat" },
    { kind: "picker", mode: "version", label: "Not the version I know" },
    { kind: "signal", signal: "too_mild", label: "Too mild" },
    { kind: "signal", signal: "too_heavy", label: "Too heavy" },
  ],
  [
    { kind: "signal", signal: "save", label: "Save for later" },
    { kind: "share", label: "Share" },
  ],
  [{ kind: "report", label: "Report this reason" }],
];

const CONFIRMATION: Readonly<Record<CardSignal, string>> = {
  not_for_me: "Got it. We'll show fewer dishes like this.",
  too_spicy: "Noted: too spicy. We'll keep the heat lower.",
  too_sweet: "Noted: too sweet.",
  too_mild: "Noted: too mild. We'll bring more heat.",
  too_heavy: "Noted: too heavy. We'll keep it lighter.",
  save: "Saved to Want to try.",
};
export const HEAT_HINT = "Want more heat? Change it in My rules.";
const FAILED = "Couldn't save. Try again.";

/** The in-card caption of a chip that keeps the card (AC-02-36): the chip's words, lower case. */
const NOTED: Partial<Record<CardSignal, string>> = { too_spicy: "Noted: too spicy", too_sweet: "Noted: too sweet" };
const INGREDIENT_NOTED = "Noted: has something I don't eat.";
const VERSION_NOTED = "Noted: not the version I know.";

/** 10 rows of 44 px and 3 gaps of 8 px: open above the button when this does not fit below it. */
const MENU_HEIGHT_PX = 10 * 44 + 3 * 8 + 16;

export interface TodayCardMenuProps {
  readonly pick: TodayPickView;
  /** The card's place name (places table, or the cuisine region), for Share. */
  readonly place: string;
  /** The Today screen's board; without it Not for me still stores the signal but leaves the card. */
  readonly board?: TodayBoard;
  /** Stand-ins for tests. */
  readonly api?: CardSignalApi;
  readonly pickerApi?: PickerApi;
  readonly navigate?: (href: string) => void;
}

export function TodayCardMenu({
  pick,
  place,
  board,
  api = cardSignalApi,
  pickerApi = fetchPickerApi,
  navigate = (href) => window.location.assign(href),
}: TodayCardMenuProps) {
  const toast = useToast();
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

  async function signal(item: SignalItem) {
    if (busy.current) return;
    busy.current = true;
    try {
      const answer = await api.send({
        signal: item.signal,
        dishId: pick.dish.dishId,
        segment: pick.segment,
        slot: pick.slot,
        ...(board ? { sessionId: board.sessionId } : {}),
      });
      const replacement = item.signal === "not_for_me" && board !== undefined ? answer.replacement : undefined;
      if (replacement !== undefined) board!.replace(pick.slot, replacement);
      // The card the caption sits on: the replacement after Not for me, else this card (AC-02-36).
      const captioned = item.signal === "not_for_me" ? (replacement ?? null) : pick;
      const captionText = item.signal === "not_for_me" ? `Replaced ${name}` : NOTED[item.signal];
      let undone = false;
      const undo = () => {
        if (undone) return;
        undone = true;
        if (captioned) board?.setCaption?.(captioned.slot, captioned.dish.dishId, null);
        if (replacement !== undefined) {
          // The server's re-checked pick, never the remembered copy [safety]; null keeps the replacement.
          void api
            .undo(answer.signalId, { slot: pick.slot, sessionId: board!.sessionId })
            .then((result) => {
              if (result && result.restored) board!.replace(pick.slot, result.restored);
            })
            .catch(() => toast.show({ message: FAILED }));
          return;
        }
        void api.undo(answer.signalId).catch(() => toast.show({ message: FAILED }));
      };
      if (captionText && captioned && board?.setCaption) {
        board.setCaption(captioned.slot, captioned.dish.dishId, { text: captionText, onUndo: undo });
      }
      toast.show({ message: CONFIRMATION[item.signal], onUndo: undo });
      if (item.signal === "too_mild" && answer.heatHint) {
        toast.show({
          message: HEAT_HINT,
          onUndo: () => navigate(MY_RULES_HREF),
          undoLabel: "My rules",
        });
      }
    } catch {
      toast.show({ message: FAILED });
    } finally {
      busy.current = false;
    }
  }

  async function share() {
    const result = await shareDish(sharePayload({ name, place, description: "" }));
    if (result === "copied") toast.show({ message: "Copied" });
    if (result === "failed") toast.show({ message: "Couldn't share. Try again." });
  }

  /** A confirmed pick from the shared picker (the picker has written it). */
  function picked(result: PickerPick) {
    setPicker(null);
    if (result.kind === "ingredient") {
      toast.show({ message: INGREDIENT_NOTED });
      // The new skip term may make shown picks ineligible: new picks go through the shared function (AC-07-18).
      board?.refresh?.();
      return;
    }
    toast.show({
      message: VERSION_NOTED,
      onUndo: () => void pickerApi.undoVersion(result.choiceId).catch(() => toast.show({ message: FAILED })),
    });
  }

  function choose(item: Item) {
    close(item.kind !== "picker");
    if (item.kind === "picker") setPicker(item.mode);
    else if (item.kind === "signal") void signal(item);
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
          onPicked={picked}
          onCancel={() => {
            setPicker(null);
            buttonRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** The caption line on a Today card (AC-02-36): where the swap line sits, with its own Undo. */
export function CardCaptionLine({ caption }: { caption: CardCaption }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p className="text-footnote text-label-secondary">{caption.text}</p>
      <Button variant="plain" className="text-subheadline" onClick={caption.onUndo}>
        Undo
      </Button>
    </div>
  );
}
