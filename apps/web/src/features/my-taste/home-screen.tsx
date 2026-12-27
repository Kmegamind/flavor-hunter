"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button, ErrorState, Icon, ListSection, PlaceMark, ToastProvider, useToast } from "../../ui";
import { PlacePicker } from "../onboarding/home/place-picker";
import type { PlaceOption, PlaceSearch } from "../onboarding/home/place-search";

import type { MyTastePlace } from "./model";

/**
 * The Home screen (issue 288; docs/features/05-my-taste.md AC-05-32 to AC-05-36; DESIGN 6.9a), pushed from the Home
 * row on My Taste. Inline title "Home", Back to My Taste and, with two or more homes, Edit / Done. "Your homes" lists
 * the homes in stored order (place marks and names from the places table, AC-06-12); with none, the onboarding
 * skipped note takes its place (AC-05-36, AC-01-09). Under it the onboarding place picker: tapping a place adds it as
 * the last home, tapping a home's selected row removes it (AC-05-32, AC-05-33). Edit mode adds a leading "Remove
 * {place}" control and a trailing "Reorder {place}" button whose menu has Move up / Move down (the non-drag reorder of
 * DESIGN 6.9a); a move is announced in a polite live region.
 *
 * Every change sends the whole new order at once (AC-05-35) and shows "Saved. Your picks update on the next refresh.",
 * or for a removal "Removed {place}." with Undo, which puts the home back at its old position (AC-05-33). Saves run
 * one after another; a failed save returns the list to what is stored and shows "Couldn't save. Try again." under it,
 * and every change queued behind it is dropped unsent (it was built on the failed list). Focus after Remove and Undo
 * follows DESIGN 6.9a; the move announcement is made only after a good save (AC-05-34).
 */

export type HomeAction = "add" | "remove" | "undo" | "reorder";
export type SaveHomes = (input: {
  homes: string[];
  action: HomeAction;
}) => Promise<{ ok: true; homes: string[] } | { ok: false; errorCode?: string }>;

export const HOMES_SAVED = "Saved. Your picks update on the next refresh.";
export const HOMES_SAVE_FAILED = "Couldn't save. Try again.";
export const NO_HOME_NOTE = "No home set, so we won't promise a taste of home.";
export const homeRemovedToast = (place: string) => `Removed ${place}.`;

type Anchor = { top?: number; bottom?: number; right: number };
type FocusTarget = { kind: "grip" | "remove" | "row" | "search"; iso2: string };

export function HomeScreen(props: { initial: readonly MyTastePlace[]; save: SaveHomes; search?: PlaceSearch }) {
  return (
    <ToastProvider>
      <HomeBody {...props} />
    </ToastProvider>
  );
}

/** The load error state (DESIGN 6.9a, 5.12): Try again renders the page on the server again. */
export function HomeLoadError() {
  const router = useRouter();
  return (
    <>
      <BackBar />
      <ErrorState
        title="Couldn't load your homes."
        message="Check your connection and try again."
        onRetry={() => router.refresh()}
      />
    </>
  );
}

function BackBar({ trailing }: { trailing?: ReactNode }) {
  return (
    <header className="grid h-navbar grid-cols-3 items-center">
      <Link
        href="/my-taste"
        className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 justify-self-start text-body text-tint"
      >
        <Icon name="chevron.right" className="size-5 rotate-180" />
        My Taste
      </Link>
      <h1 className="justify-self-center whitespace-nowrap text-headline text-label">Home</h1>
      {trailing}
    </header>
  );
}

function HomeBody({
  initial,
  save,
  search,
}: {
  initial: readonly MyTastePlace[];
  save: SaveHomes;
  search?: PlaceSearch;
}) {
  const toast = useToast();
  const [homes, setHomes] = useState<readonly MyTastePlace[]>(initial);
  const homesRef = useRef(homes);
  // What the server last confirmed: a failed save puts the list back to this.
  const stored = useRef<readonly MyTastePlace[]>(initial);
  const queue = useRef<Promise<void>>(Promise.resolve());
  // Bumped by a failed save: changes queued before it were built on the failed list, so they are dropped unsent.
  const generation = useRef(0);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Where focus goes after the next render (DESIGN 6.9a): a moved row's grip, a Remove control, a restored row or
  // the "Search places" field.
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const reorderButtons = useRef(new Map<string, HTMLButtonElement>());
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const rows = useRef(new Map<string, HTMLLIElement>());
  const body = useRef<HTMLDivElement>(null);

  const canEdit = homes.length >= 2;
  const inEdit = editing && canEdit;

  useEffect(() => {
    if (focusTarget === null) return;
    const { kind, iso2 } = focusTarget;
    const el =
      kind === "grip"
        ? reorderButtons.current.get(iso2)
        : kind === "remove"
          ? removeButtons.current.get(iso2)
          : kind === "row"
            ? (removeButtons.current.get(iso2) ?? rows.current.get(iso2))
            : body.current?.querySelector<HTMLInputElement>('input[type="search"]');
    el?.focus();
    // The focus has moved: forget the request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFocusTarget(null);
  }, [focusTarget, homes]);

  function show(next: readonly MyTastePlace[]) {
    homesRef.current = next;
    setHomes(next);
    // Edit mode needs two homes; dropping to one ends it, so it never comes back on its own (DESIGN 6.9a).
    if (next.length < 2) setEditing(false);
  }

  /** Shows `next` at once and saves it; `confirm` runs after a good save (the toast, the move announcement). */
  function change(next: readonly MyTastePlace[], action: HomeAction, confirm: () => void): Promise<void> {
    setFailed(false);
    show(next);
    const mine = generation.current;
    queue.current = queue.current.then(async () => {
      // An earlier save failed after this change was made: it carries the failed change, so it is never sent
      // (AC-05-35: the list stays at its stored state).
      if (mine !== generation.current) return;
      let ok = false;
      try {
        ok = (await save({ homes: next.map((p) => p.iso2), action })).ok;
      } catch {
        ok = false;
      }
      if (ok) {
        stored.current = next;
        confirm();
      } else {
        generation.current += 1;
        show(stored.current);
        setFailed(true);
      }
    });
    return queue.current;
  }

  function add(place: PlaceOption) {
    const current = homesRef.current;
    if (current.some((p) => p.iso2 === place.iso2)) return;
    const next = [...current, { iso2: place.iso2, displayName: place.displayName, flag: place.flag }];
    return change(next, "add", () => toast.show({ message: HOMES_SAVED }));
  }

  /** `fromEdit`: the Edit-mode Remove control was used, so focus moves on per DESIGN 6.9a. */
  function remove(iso2: string, fromEdit = false) {
    const current = homesRef.current;
    const index = current.findIndex((p) => p.iso2 === iso2);
    if (index < 0) return;
    const place = current[index];
    const next = current.filter((p) => p.iso2 !== iso2);
    if (fromEdit) {
      // Next home's Remove control, else the previous one's; with one home left Edit mode ends: "Search places".
      const neighbour = next.length >= 2 ? (next[index] ?? next[index - 1]) : undefined;
      setFocusTarget(neighbour ? { kind: "remove", iso2: neighbour.iso2 } : { kind: "search", iso2: "" });
    }
    return change(next, "remove", () =>
      toast.show({
        message: homeRemovedToast(place.displayName),
        onUndo: () => undo(place, index),
      }),
    );
  }

  function undo(place: MyTastePlace, index: number) {
    const current = homesRef.current;
    if (current.some((p) => p.iso2 === place.iso2)) return;
    const next = [...current];
    next.splice(Math.min(index, next.length), 0, place);
    setFocusTarget({ kind: "row", iso2: place.iso2 });
    return change(next, "undo", () => toast.show({ message: HOMES_SAVED }));
  }

  function move(iso2: string, by: -1 | 1) {
    setMenuFor(null);
    const current = homesRef.current;
    const from = current.findIndex((p) => p.iso2 === iso2);
    const to = from + by;
    if (from < 0 || to < 0 || to >= current.length) return;
    const next = [...current];
    const [place] = next.splice(from, 1);
    next.splice(to, 0, place);
    setFocusTarget({ kind: "grip", iso2 });
    return change(next, "reorder", () => {
      // Announced only once the save succeeds (AC-05-34); a failed save says nothing about the move.
      setAnnouncement(`${place.displayName} moved to position ${to + 1}`);
      toast.show({ message: HOMES_SAVED });
    });
  }

  return (
    <>
      <BackBar
        trailing={
          canEdit && (
            <Button
              variant="plain"
              className="justify-self-end"
              onClick={() => {
                setMenuFor(null);
                setEditing((e) => !e);
              }}
            >
              {inEdit ? "Done" : "Edit"}
            </Button>
          )
        }
      />

      <div ref={body} className="mt-4 flex flex-col gap-6 pb-6">
        <div className="flex flex-col">
          {homes.length === 0 ? (
            <p className="p-4 text-footnote text-label-secondary">{NO_HOME_NOTE}</p>
          ) : (
            <ListSection header="Your homes">
              {homes.map((p, i) => (
                <li
                  key={p.iso2}
                  ref={(el) => {
                    if (el) rows.current.set(p.iso2, el);
                    else rows.current.delete(p.iso2);
                  }}
                  tabIndex={-1}
                  className="group/row relative flex items-center gap-3 pl-4"
                >
                  {inEdit && (
                    <button
                      ref={(el) => {
                        if (el) removeButtons.current.set(p.iso2, el);
                        else removeButtons.current.delete(p.iso2);
                      }}
                      type="button"
                      aria-label={`Remove ${p.displayName}`}
                      onClick={() => void remove(p.iso2, true)}
                      className="-ml-3 flex size-touch shrink-0 items-center justify-center text-destructive"
                    >
                      <Icon name="minus" className="size-5" strokeWidth={2.4} />
                    </button>
                  )}
                  <span className="flex min-h-touch min-w-0 flex-1 items-center gap-3 self-stretch border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0">
                    <PlaceMark flag={p.flag} className="text-title-3" />
                    <span className="min-w-0 flex-1 text-body text-label">{p.displayName}</span>
                    {inEdit && (
                      <ReorderControl
                        place={p}
                        canUp={i > 0}
                        canDown={i < homes.length - 1}
                        open={menuFor === p.iso2}
                        onOpenChange={(open) => setMenuFor(open ? p.iso2 : null)}
                        onMove={(by) => void move(p.iso2, by)}
                        buttonRef={(el) => {
                          if (el) reorderButtons.current.set(p.iso2, el);
                          else reorderButtons.current.delete(p.iso2);
                        }}
                      />
                    )}
                  </span>
                </li>
              ))}
            </ListSection>
          )}
          {failed && (
            <p role="alert" className="px-4 pt-1.5 text-footnote text-destructive">
              {HOMES_SAVE_FAILED}
            </p>
          )}
        </div>

        <PlacePicker
          chosen={homes.map((p) => p.iso2)}
          onToggle={(place, on) => void (on ? add(place) : remove(place.iso2))}
          search={search}
        />
      </div>

      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </>
  );
}

/** The grip of a home in Edit mode: a button named "Reorder {place}" whose menu (DESIGN 5.10) moves it up or down. */
function ReorderControl({
  place,
  canUp,
  canDown,
  open,
  onOpenChange,
  onMove,
  buttonRef,
}: {
  place: MyTastePlace;
  canUp: boolean;
  canDown: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (by: -1 | 1) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const button = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Where the menu floats, in viewport pixels measured from the grip: below it, or above it when the space below is
  // too small. Null until measured (the menu is then rendered invisible).
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);

  // The menu lives in a portal on <body>, outside the list group's rounded clip, so the group can never cut it off or
  // scroll to show it (AC-05-34, DESIGN 6.9a and 5.10). It is placed from the grip's position on screen.
  useLayoutEffect(() => {
    // Measured before paint on every open, so a position left from an earlier open is never painted.
    if (!open) return;
    const grip = button.current?.getBoundingClientRect();
    const height = menu.current?.offsetHeight ?? 0;
    if (!grip) return;
    const right = document.documentElement.clientWidth - grip.right;
    const below = window.innerHeight - grip.bottom;
    setAnchor(
      below >= height + grip.height / 2 || below >= grip.top
        ? { top: grip.bottom, right }
        : { bottom: window.innerHeight - grip.top, right },
    );
  }, [open]);

  useLayoutEffect(() => {
    if (open && anchor) items()[0]?.focus({ preventScroll: true });
  }, [open, anchor]);

  // The menu is fixed on screen: scrolling or resizing would leave it behind its row, so either closes it.
  useEffect(() => {
    if (!open) return;
    const close = () => onOpenChange(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open, onOpenChange]);

  // A tap anywhere else closes the menu (no scrim, DESIGN 5.10).
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) onOpenChange(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open, onOpenChange]);

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (i: number) => list[(i + list.length) % list.length]?.focus();
    if (event.key === "ArrowDown") focus(at + 1);
    else if (event.key === "ArrowUp") focus(at - 1);
    else if (event.key === "Escape") {
      onOpenChange(false);
      button.current?.focus();
    } else if (event.key === "Tab") onOpenChange(false);
    else return;
    event.preventDefault();
  }

  const moves: { label: string; by: -1 | 1; show: boolean }[] = [
    { label: "Move up", by: -1, show: canUp },
    { label: "Move down", by: 1, show: canDown },
  ];

  return (
    <div className="relative -my-3 -mr-2 shrink-0">
      <button
        ref={(el) => {
          button.current = el;
          buttonRef(el);
        }}
        type="button"
        aria-label={`Reorder ${place.displayName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="flex size-touch items-center justify-center text-label-secondary"
      >
        {/* The grip (`line.3.horizontal` style, DESIGN 5.15): three short bars in the text colour. */}
        <span aria-hidden="true" className="flex w-4 flex-col gap-1">
          <span className="h-0.5 rounded-capsule bg-current" />
          <span className="h-0.5 rounded-capsule bg-current" />
          <span className="h-0.5 rounded-capsule bg-current" />
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={`Move ${place.displayName}`}
            onKeyDown={onKey}
            style={anchor ?? undefined}
            className={`fixed z-30 flex w-menu flex-col divide-y divide-separator overflow-hidden rounded-card bg-surface py-1.5 shadow-float ${
              anchor === null ? "invisible" : anchor.top !== undefined ? "mt-2" : "mb-2"
            }`}
          >
            {moves
              .filter((m) => m.show)
              .map((m) => (
                <button
                  key={m.label}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => onMove(m.by)}
                  className="flex min-h-touch items-center px-4 text-left text-body text-label focus-visible:bg-fill focus-visible:outline-none active:bg-fill"
                >
                  {m.label}
                </button>
              ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
