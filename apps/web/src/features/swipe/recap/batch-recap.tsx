"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import { Button, Icon, useToast } from "../../../ui";
import type { PickerApi } from "../../picker/api";
import { DishPicker, type PickerMode, type PickerPick } from "../../picker/dish-picker";
import type { SwipeDeckCard } from "../stack/types";

/**
 * The batch recap (issue 249; docs/features/03-swipe.md AC-03-17, AC-03-33, AC-03-34, open questions 5 and 6;
 * 12-taste-model.md AC-12-05, AC-12-08; DESIGN 5.8a). Shown when every card of the batch is answered, before anything
 * is applied; it resumes like the batch (AC-03-05).
 *
 * Four piles in a fixed order (Crave, Would order, Wouldn't order, No impression), each an `h2` header (icon + label)
 * and a `list` labelled by it. A row is a button named "{dish}, {pile}" that opens a menu of the three other piles
 * (the keyboard and screen reader alternative to drag); a mouse drag of 8 px, or a 300 ms touch hold, lifts it and a
 * drop on another pile moves it there. A move puts the dish at the top of its new pile, replaces its answer and clears
 * the chips the new pile does not carry; focus stays on the moved row and a polite live region says so. The star on a
 * Would order or Crave row toggles the dish between those two piles (the card's toggle).
 *
 * Wouldn't order rows carry the five reason chips (no heading); No impression rows carry "+ Want to eat". The two
 * picker chips open the shared picker in its deferred mode: the pick is held here and travels with Done, and only if
 * its chip is still on then (03 open question 6; the version pick follows the same default, see impl notes for
 * issue 249). Cancel records nothing. A confirmed version and "Don't show again" turn each other off, last tap wins;
 * "Has something I don't eat" combines with either (AC-03-37).
 *
 * "Done" sends one answer per recap dish in position order and applies the batch on the server in one update
 * (AC-03-17); while saving it is disabled with its label kept; on failure a toast says so and the recap stays as it
 * was. An "I'm eating this now" card is not listed (03 open question 5).
 */

export type RecapPile = "crave" | "would_order" | "wouldnt_order" | "no_impression";
export type RecapChip = "too_spicy" | "too_sweet" | "has_avoided" | "other_version" | "dont_show";

/** One recap dish's answer at Done (the pinned body of POST /api/swipe/done). */
export interface RecapAnswer {
  readonly position: number;
  readonly action: RecapPile;
  readonly chips: readonly RecapChip[];
  readonly wantToEat: boolean;
  readonly skipTerms: readonly { readonly term: string; readonly ingredient: string }[];
  /** The "Not the version I know" pick; only while that chip is on. */
  readonly versionId?: string;
}

export const RECAP_DONE_FAILED = "Couldn't save your answers. Try again.";

const PILES: readonly RecapPile[] = ["crave", "would_order", "wouldnt_order", "no_impression"];

const PILE_LABEL: Readonly<Record<RecapPile, string>> = {
  crave: "Crave",
  would_order: "Would order",
  wouldnt_order: "Wouldn't order",
  no_impression: "No impression",
};

const PILE_ICON: Readonly<Record<RecapPile, { name: "star" | "heart" | "xmark" | "minus"; className: string }>> = {
  crave: { name: "star", className: "text-pea-text" },
  would_order: { name: "heart", className: "text-matcha-text" },
  wouldnt_order: { name: "xmark", className: "text-chili-text" },
  no_impression: { name: "minus", className: "text-label-secondary" },
};

/** The reason chips in screen order (AC-03-34); this is also the order they are sent in. */
const CHIPS: readonly { readonly chip: RecapChip; readonly label: string; readonly picker?: PickerMode }[] = [
  { chip: "too_spicy", label: "Too spicy" },
  { chip: "too_sweet", label: "Too sweet" },
  { chip: "has_avoided", label: "Has something I don't eat", picker: "ingredient" },
  { chip: "other_version", label: "Not the version I know", picker: "version" },
  { chip: "dont_show", label: "Don't show again" },
];

/** A recap card: its pile and what it carries. */
interface Entry {
  readonly card: SwipeDeckCard;
  readonly pile: RecapPile;
  readonly chips: readonly RecapChip[];
  readonly wantToEat: boolean;
  readonly skipTerms: readonly { readonly term: string; readonly ingredient: string }[];
  readonly versionId: string | null;
}

const isPile = (action: SwipeDeckCard["action"]): action is RecapPile =>
  action === "crave" || action === "would_order" || action === "wouldnt_order" || action === "no_impression";

/** The answered cards the recap lists: the shared scale only (an `eat` card is not listed, 03 open question 5). */
export function recapCards(cards: readonly SwipeDeckCard[]): SwipeDeckCard[] {
  return cards.filter((c) => isPile(c.action));
}

/** Piles in order, each a list of positions, top first. */
type Order = Readonly<Record<RecapPile, readonly number[]>>;

function initialOrder(cards: readonly SwipeDeckCard[]): Order {
  const order: Record<RecapPile, number[]> = { crave: [], would_order: [], wouldnt_order: [], no_impression: [] };
  for (const c of cards) if (isPile(c.action)) order[c.action].push(c.position);
  return order;
}

/** A dish moved to another pile: its answer is replaced and the chips that pile does not carry are cleared (AC-03-33). */
function moved(entry: Entry, to: RecapPile): Entry {
  return {
    ...entry,
    pile: to,
    chips: to === "wouldnt_order" ? entry.chips : [],
    skipTerms: to === "wouldnt_order" ? entry.skipTerms : [],
    versionId: to === "wouldnt_order" ? entry.versionId : null,
    wantToEat: to === "no_impression" ? entry.wantToEat : false,
  };
}

/** How far a mouse must move before a pressed row lifts (DESIGN 5.8a). */
const MOUSE_LIFT_PX = 8;
/** How long a touch must hold before a row lifts (DESIGN 5.8a). */
const TOUCH_HOLD_MS = 300;

interface Drag {
  readonly position: number;
  readonly pointerId: number;
  readonly startY: number;
  readonly dy: number;
  readonly lifted: boolean;
  readonly over: RecapPile | null;
}

export function BatchRecap({
  cards,
  pickerApi,
  onDone,
}: {
  /** The batch's cards; only the answered shared-scale ones are listed. */
  cards: readonly SwipeDeckCard[];
  pickerApi?: PickerApi;
  /** Sends the answers; true when the batch was applied (the screen then shows Picks Refreshed). */
  onDone: (answers: RecapAnswer[]) => Promise<boolean>;
}) {
  const toast = useToast();
  const [entries, setEntries] = useState<ReadonlyMap<number, Entry>>(
    () =>
      new Map(
        recapCards(cards).map((card) => [
          card.position,
          { card, pile: card.action as RecapPile, chips: [], wantToEat: false, skipTerms: [], versionId: null },
        ]),
      ),
  );
  const [order, setOrder] = useState<Order>(() => initialOrder(cards));
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [picker, setPicker] = useState<{ position: number; mode: PickerMode } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [saving, setSaving] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClick = useRef(false);
  const focusAfterMove = useRef<{ position: number; target: "row" | "star" } | null>(null);
  const rows = useRef(new Map<number, HTMLButtonElement>());
  const stars = useRef(new Map<number, HTMLButtonElement>());
  const groups = useRef(new Map<RecapPile, HTMLElement>());
  const firstHeader = useRef<HTMLHeadingElement>(null);
  const doneBar = useRef<HTMLDivElement>(null);
  const baseId = useId();

  // The tab bar is hidden while the recap shows, so Done is the only bottom bar (DESIGN 5.8a Bars, 5.1). The marker
  // lives on <body> and is set from a layout effect: with cacheComponents a route left by navigation stays in the DOM
  // (hidden by Activity), so a static attribute on the recap kept hiding the bar; Activity runs this cleanup on hide.
  useLayoutEffect(() => {
    document.body.toggleAttribute("data-hides-tab-bar", true);
    return () => document.body.removeAttribute("data-hides-tab-bar");
  }, []);

  // On entry, focus moves to the first pile header (DESIGN 5.8a Accessibility).
  useEffect(() => {
    firstHeader.current?.focus();
  }, []);

  // After a move, focus stays on the moved row in its new pile (after a star press: on its star there, DESIGN 5.8a).
  useLayoutEffect(() => {
    const target = focusAfterMove.current;
    if (target === null) return;
    focusAfterMove.current = null;
    const el = (target.target === "star" ? stars.current.get(target.position) : undefined) ?? rows.current.get(target.position);
    el?.focus();
  });

  const move = useCallback(
    (position: number, to: RecapPile, options: { focus?: "row" | "star" | false } = {}) => {
      const entry = entries.get(position);
      if (!entry || entry.pile === to) return;
      setEntries((current) => {
        const next = new Map(current);
        const e = next.get(position);
        if (e) next.set(position, moved(e, to));
        return next;
      });
      setOrder((current) => {
        const next = { ...current } as Record<RecapPile, readonly number[]>;
        for (const pile of PILES) next[pile] = current[pile].filter((p) => p !== position);
        next[to] = [position, ...next[to]];
        return next;
      });
      setAnnouncement(`${entry.card.card.name} moved to ${PILE_LABEL[to]}`);
      if (options.focus !== false) focusAfterMove.current = { position, target: options.focus ?? "row" };
    },
    [entries],
  );

  const update = (position: number, change: (e: Entry) => Entry) =>
    setEntries((current) => {
      const e = current.get(position);
      if (!e) return current;
      const next = new Map(current);
      next.set(position, change(e));
      return next;
    });

  function tapChip(position: number, chip: (typeof CHIPS)[number]) {
    const entry = entries.get(position);
    if (!entry) return;
    const on = entry.chips.includes(chip.chip);
    if (on) {
      update(position, (e) => ({
        ...e,
        chips: e.chips.filter((c) => c !== chip.chip),
        ...(chip.chip === "has_avoided" ? { skipTerms: [] } : {}),
        ...(chip.chip === "other_version" ? { versionId: null } : {}),
      }));
      return;
    }
    if (chip.picker) {
      if (pickerApi) setPicker({ position, mode: chip.picker });
      return;
    }
    // Don't show again turns a confirmed version pick off (AC-03-37: last tap wins).
    update(position, (e) => ({
      ...e,
      chips: [...e.chips.filter((c) => !(chip.chip === "dont_show" && c === "other_version")), chip.chip],
      ...(chip.chip === "dont_show" ? { versionId: null } : {}),
    }));
  }

  function onPicked(pick: PickerPick) {
    if (!picker) return;
    const { position } = picker;
    setPicker(null);
    if (pick.kind === "ingredient") {
      update(position, (e) => ({
        ...e,
        chips: e.chips.includes("has_avoided") ? e.chips : [...e.chips, "has_avoided"],
        skipTerms: [...e.skipTerms.filter((t) => t.term !== pick.term), { term: pick.term, ingredient: pick.ingredient }],
      }));
    } else {
      // A confirmed version turns Don't show again off (AC-03-37: last tap wins).
      update(position, (e) => ({
        ...e,
        chips: [...e.chips.filter((c) => c !== "other_version" && c !== "dont_show"), "other_version"],
        versionId: pick.versionId,
      }));
    }
  }

  async function done() {
    if (saving) return;
    setSaving(true);
    const answers: RecapAnswer[] = [...entries.values()]
      .sort((a, b) => a.card.position - b.card.position)
      .map((e) => {
        const chips = CHIPS.map((c) => c.chip).filter((c) => e.pile === "wouldnt_order" && e.chips.includes(c));
        return {
          position: e.card.position,
          action: e.pile,
          chips,
          wantToEat: e.pile === "no_impression" && e.wantToEat,
          skipTerms: chips.includes("has_avoided") ? e.skipTerms : [],
          ...(chips.includes("other_version") && e.versionId ? { versionId: e.versionId } : {}),
        };
      });
    const ok = await onDone(answers).catch(() => false);
    if (!ok) {
      toast.show({ message: RECAP_DONE_FAILED });
      setSaving(false);
    }
  }

  // ---- drag (DESIGN 5.8a "Moving by drag") ----------------------------------------------------------------------

  const pileAt = (y: number, x: number): RecapPile | null => {
    for (const pile of PILES) {
      const r = groups.current.get(pile)?.getBoundingClientRect();
      if (r && y >= r.top && y <= r.bottom && x >= r.left && x <= r.right) return pile;
    }
    return null;
  };

  const setDragState = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const endDrag = useCallback(() => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    dragRef.current = null;
    setDrag(null);
  }, []);

  // A touch-lifted row owns the finger: the page must not take the gesture over as a scroll (which cancels the
  // pointer). `touch-action` is fixed when the touch starts, so the row keeps `pan-y` for a plain scroll and the
  // touchmoves after the hold are cancelled here instead (DESIGN 5.8a "Moving by drag").
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const hold = (event: TouchEvent) => {
      if (dragRef.current?.lifted && event.cancelable) event.preventDefault();
    };
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, []);

  // Escape while a row is lifted returns it (nothing moves).
  useEffect(() => {
    if (!drag?.lifted) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        suppressClick.current = true;
        endDrag();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drag?.lifted, endDrag]);

  function rowPointerDown(position: number, event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    suppressClick.current = false;
    const start: Drag = { position, pointerId: event.pointerId, startY: event.clientY, dy: 0, lifted: false, over: null };
    setDragState(start);
    if (event.pointerType !== "mouse") {
      holdTimer.current = setTimeout(() => {
        const current = dragRef.current;
        if (current && current.position === position) setDragState({ ...current, lifted: true });
      }, TOUCH_HOLD_MS);
    }
  }

  function rowPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dy = event.clientY - current.startY;
    let lifted = current.lifted;
    if (!lifted && event.pointerType === "mouse" && Math.abs(dy) >= MOUSE_LIFT_PX) lifted = true;
    if (!lifted && event.pointerType !== "mouse" && Math.abs(dy) >= MOUSE_LIFT_PX) {
      // A touch that moves before the hold is a scroll, not a drag.
      endDrag();
      return;
    }
    if (lifted && !event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setDragState({ ...current, dy, lifted, over: lifted ? pileAt(event.clientY, event.clientX) : null });
  }

  function rowPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (current.lifted) {
      suppressClick.current = true;
      const target = pileAt(event.clientY, event.clientX);
      endDrag();
      // Dropping outside any pile returns the row.
      if (target) move(current.position, target);
      return;
    }
    endDrag();
  }

  function rowClick(position: number) {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setMenuFor((open) => (open === position ? null : position));
  }

  const recapEntries = (pile: RecapPile) =>
    order[pile].map((p) => entries.get(p)).filter((e): e is Entry => e !== undefined);

  const pickerEntry = picker ? entries.get(picker.position) : undefined;

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-8 pb-4">
        {PILES.map((pile, i) => {
          const headerId = `${baseId}-${pile}`;
          const list = recapEntries(pile);
          const icon = PILE_ICON[pile];
          return (
            <section key={pile} ref={(el) => void (el ? groups.current.set(pile, el) : groups.current.delete(pile))}>
              <h2
                id={headerId}
                ref={i === 0 ? firstHeader : undefined}
                tabIndex={-1}
                className="flex items-center gap-1.5 px-1 pb-2 text-headline text-label outline-none"
              >
                <Icon name={icon.name} filled={pile === "crave"} className={icon.className} />
                {PILE_LABEL[pile]}
              </h2>
              <ul
                aria-labelledby={headerId}
                className={`flex flex-col overflow-visible rounded-card ${
                  list.length === 0 ? "min-h-touch border border-dashed border-separator" : "bg-surface"
                } ${drag?.lifted && drag.over === pile ? "outline-2 outline-tint" : ""}`}
              >
                {list.map((entry) => (
                  <RecapRow
                    key={entry.card.position}
                    entry={entry}
                    menuOpen={menuFor === entry.card.position}
                    lifted={drag?.lifted === true && drag.position === entry.card.position ? drag.dy : null}
                    rowRef={(el) => void (el ? rows.current.set(entry.card.position, el) : rows.current.delete(entry.card.position))}
                    bottomLimit={() => doneBar.current?.getBoundingClientRect().top || window.innerHeight}
                    starRef={(el) => void (el ? stars.current.set(entry.card.position, el) : stars.current.delete(entry.card.position))}
                    onRowClick={() => rowClick(entry.card.position)}
                    onPointerDown={(e) => rowPointerDown(entry.card.position, e)}
                    onPointerMove={rowPointerMove}
                    onPointerUp={rowPointerUp}
                    onPointerCancel={endDrag}
                    onCloseMenu={(focusRow) => {
                      setMenuFor(null);
                      if (focusRow) rows.current.get(entry.card.position)?.focus();
                    }}
                    onMove={(to) => {
                      setMenuFor(null);
                      move(entry.card.position, to);
                    }}
                    onStar={() => move(entry.card.position, entry.pile === "crave" ? "would_order" : "crave", { focus: "star" })}
                    onChip={(chip) => tapChip(entry.card.position, chip)}
                    onWantToEat={() => update(entry.card.position, (e) => ({ ...e, wantToEat: !e.wantToEat }))}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      {/* The bottom action bar holds the only button (DESIGN 5.1, 5.8a). */}
      <div ref={doneBar} className="sticky bottom-0 mt-auto bg-bg pt-2 pb-4">
        <Button block disabled={saving} onClick={() => void done()}>
          Done
        </Button>
      </div>
      {picker && pickerApi && pickerEntry && (
        <DishPicker
          mode={picker.mode}
          versionId={pickerEntry.card.dishId}
          api={pickerApi}
          deferred
          onPicked={onPicked}
          onCancel={() => setPicker(null)}
        />
      )}
    </div>
  );
}

function RecapRow({
  entry,
  menuOpen,
  lifted,
  rowRef,
  starRef,
  bottomLimit,
  onRowClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onCloseMenu,
  onMove,
  onStar,
  onChip,
  onWantToEat,
}: {
  entry: Entry;
  menuOpen: boolean;
  /** The vertical offset while this row is lifted; null when it is not. */
  lifted: number | null;
  rowRef: (el: HTMLButtonElement | null) => void;
  starRef: (el: HTMLButtonElement | null) => void;
  /** The lowest point on screen the menu may reach: the top of the Done bar. */
  bottomLimit: () => number;
  onRowClick: () => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: () => void;
  onCloseMenu: (focusRow: boolean) => void;
  onMove: (to: RecapPile) => void;
  onStar: () => void;
  onChip: (chip: (typeof CHIPS)[number]) => void;
  onWantToEat: () => void;
}) {
  const { card, pile } = entry;
  const name = card.card.name;
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);

  // The menu opens below the row; when it would run off the bottom of the screen or under the Done bar, it opens
  // above the row instead (DESIGN 5.10). Measured before paint, so it never shows in the wrong place.
  const [above, setAbove] = useState(false);
  const [wasOpen, setWasOpen] = useState(menuOpen);
  if (wasOpen !== menuOpen) {
    setWasOpen(menuOpen);
    if (!menuOpen) setAbove(false);
  }
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const menu = menuRef.current;
    const last = items().at(-1);
    if (menu && last && !above) {
      // Layout sizes, not the box mid-way through the opening scale.
      const top = menu.getBoundingClientRect().top;
      const offScreen = top + menu.offsetHeight > Math.min(window.innerHeight, bottomLimit());
      const r = last.getBoundingClientRect();
      const y = top + last.offsetTop + last.offsetHeight / 2;
      const at = typeof document.elementFromPoint === "function" ? document.elementFromPoint(r.x + r.width / 2, y) : null;
      const covered = at !== null && !menu.contains(at);
      if (offScreen || covered) setAbove(true);
    }
    items()[0]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen, above]);

  // A tap anywhere else closes the menu (no scrim, DESIGN 5.10).
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: globalThis.PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onCloseMenu(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuOpen, onCloseMenu]);

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (i: number) => list[(i + list.length) % list.length]?.focus();
    if (event.key === "ArrowDown") focus(at + 1);
    else if (event.key === "ArrowUp") focus(at - 1);
    else if (event.key === "Home") focus(0);
    else if (event.key === "End") focus(list.length - 1);
    else if (event.key === "Escape") onCloseMenu(true);
    else if (event.key === "Tab") {
      // Close and put focus back on the row; the browser's Tab then moves on from there (DESIGN 8, 5.10).
      onCloseMenu(true);
      return;
    } else return;
    event.preventDefault();
  }

  const starred = pile === "crave";
  const liftStyle: CSSProperties | undefined = lifted === null ? undefined : { translate: `0 ${lifted}px` };
  const flag = card.card.place.flag;

  return (
    <li
      className={`relative flex flex-col border-b-(length:--spacing-hairline) border-separator last:border-b-0 ${
        lifted === null ? "" : "z-20 rounded-card bg-surface shadow-float"
      }`}
      style={liftStyle}
    >
      {/* The row button's visible text is the dish name, its name "{dish}, {pile}"; its ::after covers the whole row,
          so the tile and the place line are part of the tap and drag target. */}
      <div className="relative flex min-h-14 items-center gap-3 py-2 pl-4">
        <span
          aria-hidden="true"
          className="flex size-tile-sm shrink-0 items-center justify-center rounded-control text-label-secondary"
          style={
            {
              "--tile-hue": card.card.tileHue,
              background: "hsl(var(--tile-hue) var(--tile-saturation) var(--tile-lightness))",
            } as CSSProperties
          }
        >
          <Icon name="fork.knife" className="size-5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <button
            ref={rowRef}
            type="button"
            // Starts with the visible name, so speech input finds it (WCAG 2.5.3).
            aria-label={`${name}, ${PILE_LABEL[pile]}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            onClick={onRowClick}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            // A long press lifts the row; it must not open the browser's context menu or callout.
            onContextMenu={(event) => event.preventDefault()}
            className="touch-pan-y [-webkit-touch-callout:none] text-left text-body text-label select-none after:absolute after:inset-0 after:content-[''] active:after:bg-fill"
          >
            {name}
          </button>
          <span className="text-footnote text-label-secondary">
            {flag ? `${flag} ` : ""}
            {card.card.place.name}
          </span>
        </span>
        {(pile === "would_order" || pile === "crave") && (
          <button
            ref={starRef}
            type="button"
            aria-label={`Move ${name} to ${starred ? "Would order" : "Crave"}`}
            aria-pressed={starred}
            onClick={onStar}
            className="relative z-10 flex size-touch shrink-0 items-center justify-center text-pea-text [&_svg]:size-5"
          >
            <Icon name="star" filled={starred} />
          </button>
        )}
      </div>
      {pile === "wouldnt_order" && (
        <div className="flex flex-wrap gap-x-2 gap-y-3 pr-4 pb-3 pl-[calc(var(--spacing-margin)+var(--spacing-tile-sm)+var(--spacing)*3)]">
          {CHIPS.map((chip) => {
            const on = entry.chips.includes(chip.chip);
            return (
              <ToggleChip key={chip.chip} on={on} onClick={() => onChip(chip)}>
                {chip.label}
              </ToggleChip>
            );
          })}
        </div>
      )}
      {pile === "no_impression" && (
        <div className="flex flex-wrap gap-2 pr-4 pb-3 pl-[calc(var(--spacing-margin)+var(--spacing-tile-sm)+var(--spacing)*3)]">
          <ToggleChip on={entry.wantToEat} onClick={onWantToEat} plus>
            Want to eat
          </ToggleChip>
        </div>
      )}
      {menuOpen && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Move ${name} to`}
          onKeyDown={onMenuKey}
          className={`absolute right-4 z-30 flex w-menu ${above ? "bottom-full mb-1 origin-bottom-right" : "top-full mt-1 origin-top-right"} flex-col divide-y divide-separator overflow-hidden rounded-card bg-surface shadow-float transition-[opacity,scale] duration-(--duration-base) ease-(--ease-standard) starting:scale-90 starting:opacity-0 motion-reduce:starting:scale-100`}
        >
          {PILES.filter((p) => p !== pile).map((p) => (
            <button
              key={p}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => onMove(p)}
              className="flex min-h-touch items-center gap-2 px-4 text-left text-body text-label focus-visible:bg-fill focus-visible:outline-none active:bg-fill"
            >
              <Icon name={PILE_ICON[p].name} filled={p === "crave"} className={PILE_ICON[p].className} />
              {PILE_LABEL[p]}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

/** A toggle chip (DESIGN 5.6, 5.8a): off `--color-fill` / `--color-label`; on `--color-tint` / `--color-on-tint` + checkmark. */
function ToggleChip({
  on,
  onClick,
  plus = false,
  children,
}: {
  on: boolean;
  onClick: () => void;
  /** "+ Want to eat": a plus icon while off. */
  plus?: boolean;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className="relative inline-flex h-control shrink-0 items-center gap-1 rounded-capsule bg-fill px-3 text-subheadline text-label select-none before:absolute before:inset-x-0 before:top-1/2 before:h-touch before:-translate-y-1/2 before:content-[''] active:opacity-70 aria-pressed:bg-tint aria-pressed:text-on-tint"
    >
      {on ? <Icon name="checkmark" className="size-4" strokeWidth={2.4} /> : plus ? <Icon name="plus" className="size-4" /> : null}
      {children}
    </button>
  );
}
