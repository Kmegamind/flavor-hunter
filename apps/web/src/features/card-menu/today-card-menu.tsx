"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { CardSignal } from "../../server/signals/card-signals";
import type { TodayPickView } from "../../server/today/picks";
import { buttonClasses, useToast } from "../../ui";
import { useReportReason } from "../reasons/store";

import { cardSignalApi, type CardSignalApi } from "./api";
import { shareDish, sharePayload } from "./share";

/**
 * The Today card's ⋯ menu (issue #71; docs/features/02-today.md AC-02-26 to AC-02-28, 04-feedback.md AC-04-10,
 * AC-04-11, AC-04-13; DESIGN 5.10). Groups: [Not for me] · [Too spicy, Too mild, Too heavy] · [Save for later, Share]
 * · [Report this reason].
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

/** What the menu may change on the Today screen: the card in its own slot (Not for me and its Undo). */
export interface TodayBoard {
  readonly sessionId: string;
  replace(slot: number, pick: TodayPickView | null): void;
}

type SignalItem = { kind: "signal"; signal: CardSignal; label: string };
type Item = SignalItem | { kind: "share"; label: string } | { kind: "report"; label: string };

const GROUPS: readonly (readonly Item[])[] = [
  [{ kind: "signal", signal: "not_for_me", label: "Not for me" }],
  [
    { kind: "signal", signal: "too_spicy", label: "Too spicy" },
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
  too_mild: "Noted: too mild. We'll bring more heat.",
  too_heavy: "Noted: too heavy. We'll keep it lighter.",
  save: "Saved to Want to try.",
};
export const HEAT_HINT = "Want more heat? Change it in My rules.";
const FAILED = "Couldn't save. Try again.";

/** 7 rows of 44 px and 3 gaps of 8 px: open above the button when this does not fit below it. */
const MENU_HEIGHT_PX = 7 * 44 + 3 * 8 + 16;

export interface TodayCardMenuProps {
  readonly pick: TodayPickView;
  /** The card's place name (places table, or the cuisine region), for Share. */
  readonly place: string;
  /** The Today screen's board; without it Not for me still stores the signal but leaves the card. */
  readonly board?: TodayBoard;
  /** Stand-ins for tests. */
  readonly api?: CardSignalApi;
  readonly navigate?: (href: string) => void;
}

export function TodayCardMenu({
  pick,
  place,
  board,
  api = cardSignalApi,
  navigate = (href) => window.location.assign(href),
}: TodayCardMenuProps) {
  const toast = useToast();
  const reportReason = useReportReason(pick, place);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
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
      const replaced = item.signal === "not_for_me" && board !== undefined && answer.replacement !== undefined;
      if (replaced) board.replace(pick.slot, answer.replacement ?? null);
      toast.show({
        message: CONFIRMATION[item.signal],
        onUndo: () => {
          if (replaced) board.replace(pick.slot, pick);
          void api.undo(answer.signalId).catch(() => toast.show({ message: FAILED }));
        },
      });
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

  function choose(item: Item) {
    close();
    if (item.kind === "signal") void signal(item);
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
    </div>
  );
}
