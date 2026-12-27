"use client";

import Link from "next/link";
import { useCallback, useState, type ReactNode } from "react";

import { Button, buttonClasses, Icon, Sheet, useToast } from "../../../ui";
import { DishCard } from "../../dish-card/dish-card";
import type { EatThisApi } from "../../eat-this/api";
import { EatThisProvider, useEatenTodayKnown } from "../../eat-this/eat-this-state";
import { COULDNT_SAVE, COULDNT_UNDO } from "../../eat-this/stamp-toast";
import { recipeHref } from "../../recipe/api";
import { swipeCardSlots } from "../../swipe/stack/card-slots";
import type { SwipeDeckCard } from "../../swipe/stack/types";
import {
  ANSWER_REMOVED_STILL_FAVOURITE,
  ledgerActionsApi,
  MOVED_BACK,
  removedMessage,
  type LedgerActionsApi,
} from "../actions/api";
import { LedgerRow } from "../actions/ledger-row";
import { LEDGER_LIST_META, type LedgerList, type LedgerRowView } from "../model";

/**
 * One My dishes list (issue #90, issue 253; AC-05-17, AC-05-18, AC-05-22; DESIGN 6.9 "List"), pushed from My Taste:
 * an inline title, a back link and the rows newest first (the server sorts them). Each row: image tile, dish name, and
 * "{flag} {place} · {date or source}". Rows are history: they show what the user saved or rated, not what fits their
 * rules today. Empty: one footnote line (AC-05-22, exact copy). `failed`: the rows could not be read; one quiet line.
 *
 * Row actions (issue 103; AC-05-19 to AC-05-21, see ../actions/ledger-row.tsx): Liked rows have the Crave star
 * (it moves the row between the Crave and Would order parts; a failed toggle puts it back). Liked and Want to eat get an "Edit"
 * bar button and swipe-to-remove; Not for me rows an always-visible Undo. Every action hides the row at once and shows
 * a toast with Undo for 5 s (PRD rule 4) that puts the row back in its place; a failed action brings the row back.
 * Needs a `ToastProvider` above.
 */
export function LedgerListScreen({
  list,
  rows,
  failed = false,
  api = ledgerActionsApi,
  eatApi,
}: {
  list: LedgerList;
  rows: readonly LedgerRowView[];
  failed?: boolean;
  /** Stand-in for the ledger action routes in tests. */
  api?: LedgerActionsApi;
  /** Stand-in for the Eat this routes in tests. */
  eatApi?: EatThisApi;
}) {
  const meta = LEDGER_LIST_META[list];
  const toast = useToast();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<SwipeDeckCard | null>(null);
  // The star toggle (issue 253): the rows' Crave state as changed here, and the dishes moved by it, newest move first.
  const [craveOf, setCraveOf] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [moved, setMoved] = useState<readonly string[]>([]);

  // Rows whose answer was removed but which stay as an onboarding favourite (AC-05-17): shown as the "Favourite" row.
  const [favouriteOf, setFavouriteOf] = useState<ReadonlySet<string>>(new Set());

  const shown = rows.map((r) =>
    favouriteOf.has(r.dishId)
      ? { ...r, crave: false, favourite: true }
      : craveOf.has(r.dishId)
        ? { ...r, crave: craveOf.get(r.dishId)! }
        : r,
  );
  // Liked: the Crave part first, then Would order (AC-05-17); a row moved by its star goes to the top of its part.
  const rank = (r: LedgerRowView) => (moved.includes(r.dishId) ? moved.indexOf(r.dishId) - moved.length : shown.indexOf(r));
  const ordered =
    list === "loved"
      ? [...shown].sort((a, b) => Number(b.crave) - Number(a.crave) || rank(a) - rank(b))
      : shown;
  const visible = ordered.filter((r) => !hidden.has(r.dishId));
  const canEdit = list !== "not_for_me" && !failed && visible.length > 0;

  const hide = useCallback((dishId: string, on: boolean) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (on) next.add(dishId);
      else next.delete(dishId);
      return next;
    });
  }, []);

  const remove = useCallback(
    async (row: LedgerRowView) => {
      hide(row.dishId, true);
      let signalIds: string[];
      let stillFavourite: boolean | undefined;
      try {
        ({ signalIds, stillFavourite } = await api.remove(list, row.dishId));
      } catch {
        hide(row.dishId, false);
        toast.show({ message: COULDNT_SAVE });
        return;
      }
      if (stillFavourite) {
        const favourite = (on: boolean) =>
          setFavouriteOf((prev) => {
            const next = new Set(prev);
            if (on) next.add(row.dishId);
            else next.delete(row.dishId);
            return next;
          });
        favourite(true);
        hide(row.dishId, false);
        toast.show({
          message: ANSWER_REMOVED_STILL_FAVOURITE,
          onUndo: () => {
            api.restore(signalIds).then(
              () => favourite(false),
              () => toast.show({ message: COULDNT_UNDO }),
            );
          },
        });
        return;
      }
      toast.show({
        message: list === "not_for_me" ? MOVED_BACK : removedMessage(list),
        onUndo: () => {
          api.restore(signalIds).then(
            () => hide(row.dishId, false),
            () => toast.show({ message: COULDNT_UNDO }),
          );
        },
      });
    },
    [api, hide, list, toast],
  );

  const toggleCrave = useCallback(
    async (row: LedgerRowView) => {
      const before = { craveOf, moved };
      const next = !row.crave;
      setCraveOf((prev) => new Map(prev).set(row.dishId, next));
      setMoved((prev) => [row.dishId, ...prev.filter((id) => id !== row.dishId)]);
      try {
        await api.setCrave(row.dishId, next);
      } catch {
        setCraveOf(before.craveOf);
        setMoved(before.moved);
        toast.show({ message: COULDNT_SAVE });
      }
    },
    [api, craveOf, moved, toast],
  );

  const body: ReactNode = failed ? (
    <p className="px-1 text-center text-footnote text-label-secondary">Couldn&apos;t load this list. Go back and try again.</p>
  ) : visible.length === 0 ? (
    <p className="px-4 pt-16 text-center text-footnote text-label-secondary">{meta.empty}</p>
  ) : (
    <Rows>
      {visible.map((row) => (
        <LedgerRow
          key={row.dishId}
          list={list}
          row={row}
          editing={editing && canEdit}
          onRemove={() => void remove(row)}
          onOpen={() => setOpen(row.card)}
          onToggleCrave={() => void toggleCrave(row)}
        />
      ))}
    </Rows>
  );

  return (
    <>
      <header className="grid h-navbar grid-cols-3 items-center">
        <Link
          href="/my-taste"
          className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 justify-self-start text-body text-tint"
        >
          <Icon name="chevron.right" className="size-5 rotate-180" />
          My Taste
        </Link>
        <h1 className="justify-self-center whitespace-nowrap text-headline text-label">{meta.title}</h1>
        {canEdit && (
          <Button variant="plain" className="-mr-1 justify-self-end" onClick={() => setEditing((e) => !e)}>
            {editing ? "Done" : "Edit"}
          </Button>
        )}
      </header>
      <div className="mt-4 pb-6">
        {list === "want_to_try" && !failed && rows.length > 0 ? (
          <EatThisProvider api={eatApi}>{body}</EatThisProvider>
        ) : (
          body
        )}
      </div>
      <Sheet open={open !== null} onClose={() => setOpen(null)} title={open?.card.name ?? ""} done>
        {open && <LovedDetail card={open} />}
      </Sheet>
    </>
  );
}

/**
 * The rows. In Want to try they are busy until today's meals are read (issue 212): until then an Eat this button
 * cannot yet show whether its dish was eaten today.
 */
function Rows({ children }: { children: ReactNode }) {
  const known = useEatenTodayKnown();
  return (
    <ul className="overflow-hidden rounded-card bg-surface" aria-busy={known ? undefined : true}>
      {children}
    </ul>
  );
}

/** The dish detail sheet from Loved (DESIGN 5.7 "Dish detail sheet": Loved → Cook): the card at full length and Cook. */
function LovedDetail({ card }: { card: SwipeDeckCard }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="[&_[data-part]:empty]:hidden [&_[data-part=description]]:line-clamp-none">
        <DishCard card={card.card} slots={swipeCardSlots(card)} />
      </div>
      <div className="sticky -bottom-4 -mx-4 -mb-4 flex flex-col border-t-(length:--spacing-hairline) border-separator bg-surface p-4">
        <Link href={recipeHref(card.dishId)} className={buttonClasses("prominent", "w-full")}>
          Cook
        </Link>
      </div>
    </div>
  );
}
