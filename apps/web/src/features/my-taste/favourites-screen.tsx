"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button, ErrorState, Icon, ListRow, ListSection, ToastProvider, useToast } from "../../ui";
import { httpFavouritesApi, suggestionCard, type FavouritesApi, type SearchAnswer, type Suggestion } from "../onboarding/favourites/api";
import { favouriteKey, type FavouriteCard } from "../onboarding/favourites/card";
import { EmptyTile, MIN_QUERY_LETTERS, PlaceLine, SEARCH_DEBOUNCE_MS, Tile } from "../onboarding/favourites/favourites-step";
import type { Candidate, LookupPick } from "../onboarding/favourites/rows";
import type { FavouriteAnswer } from "../onboarding/flow/answers";

/**
 * The Favourites screen (issue 309; docs/features/05-my-taste.md AC-05-41 to AC-05-43; DESIGN 6.9b), pushed from the
 * Favourites row on My Taste. Inline title "Favourites", Back to My Taste and, with one or more favourites, Edit /
 * Done. "Your favourites" lists the favourites in position order with the onboarding step-2 row content (tile, name,
 * "{flag} {place}"); with none, "No favourites" takes its place. Edit mode adds a leading "Remove {dish}" control (no
 * reorder: order has no effect). While fewer than 3 are kept, the onboarding step-2 search shows under them: tapping a
 * suggestion adds it, "Find this dish" runs the AI lookup with its pending, "Which one?" and failure rows (AC-01-10 to
 * AC-01-14). Search results are not filtered by the user's rules (AC-01-16).
 *
 * Every change is one single-row save (AC-05-42): a removal shows "Removed {dish} from favourites." with Undo, which
 * puts it back at its old position; an add takes the lowest free position and shows "Saved. Your picks update on the
 * next refresh.". Saves run one after another; a failed save returns the list to what is stored and shows "Couldn't
 * save. Try again." under it, and every change queued behind it is dropped unsent. Focus after Remove and Undo
 * follows DESIGN 6.9a.
 */

export type FavouriteEdit =
  | { action: "add"; favourite: FavouriteAnswer }
  | { action: "remove"; favourite: FavouriteAnswer }
  | { action: "undo"; favourite: FavouriteAnswer; position: number };
export type SaveFavourite = (
  input: FavouriteEdit,
) => Promise<
  { ok: true; favourites: { position: number; favourite: FavouriteAnswer }[] } | { ok: false; errorCode?: string }
>;

/** One favourite as the screen shows it: the onboarding step-2 row and its stored position (AC-05-43). */
export type FavouriteScreenRow = FavouriteCard & { readonly position: number };

export const FAVOURITES_SAVED = "Saved. Your picks update on the next refresh.";
export const FAVOURITES_SAVE_FAILED = "Couldn't save. Try again.";
export const NO_FAVOURITES = "No favourites";
export const favouriteRemovedToast = (dish: string) => `Removed ${dish} from favourites.`;
/** MAX_FAVOURITES (src/server/favourites/favourites.ts; AC-01-15). */
const MAX = 3;

type Lookup =
  | { status: "pending"; text: string; pick: LookupPick | null }
  | { status: "choice"; text: string; candidates: readonly Candidate[] }
  | { status: "failed"; text: string; pick: LookupPick | null };
type FocusTarget = { kind: "remove" | "row"; key: string } | { kind: "search" };

const byPosition = (rows: readonly FavouriteScreenRow[]) => [...rows].sort((a, b) => a.position - b.position);
const keyOf = (row: { favourite: FavouriteAnswer }) => favouriteKey(row.favourite);
const longEnough = (q: string) => q.replace(/\s+/g, "").length >= MIN_QUERY_LETTERS;

export function FavouritesScreen(props: { initial: readonly FavouriteScreenRow[]; save: SaveFavourite; api?: FavouritesApi }) {
  return (
    <ToastProvider>
      <FavouritesBody {...props} />
    </ToastProvider>
  );
}

/** The load error state (DESIGN 6.9b, 5.12; AC-05-43): Try again renders the page on the server again. */
export function FavouritesLoadError() {
  const router = useRouter();
  return (
    <>
      <BackBar />
      <ErrorState
        title="Couldn't load your favourites."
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
      <h1 className="justify-self-center whitespace-nowrap text-headline text-label">Favourites</h1>
      {trailing}
    </header>
  );
}

function FavouritesBody({
  initial,
  save,
  api = httpFavouritesApi,
}: {
  initial: readonly FavouriteScreenRow[];
  save: SaveFavourite;
  api?: FavouritesApi;
}) {
  const toast = useToast();
  const [rows, setRows] = useState<readonly FavouriteScreenRow[]>(() => byPosition(initial));
  const rowsRef = useRef(rows);
  // What the server last confirmed: a failed save puts the list back to this.
  const stored = useRef<readonly FavouriteScreenRow[]>(rows);
  // Every row this screen has shown, by favourite: the server answers positions and favourites only.
  const cards = useRef(new Map<string, FavouriteCard>(initial.map((r) => [keyOf(r), r])));
  const queue = useRef<Promise<void>>(Promise.resolve());
  // Bumped by a failed save: changes queued before it were built on the failed list, so they are dropped unsent.
  const generation = useRef(0);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<(SearchAnswer & { query: string }) | null>(null);
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const rowEls = useRef(new Map<string, HTMLLIElement>());
  const body = useRef<HTMLDivElement>(null);

  const inEdit = editing && rows.length > 0;
  const canAdd = rows.length + (lookup ? 1 : 0) < MAX;

  useEffect(() => {
    if (focusTarget === null) return;
    const el =
      focusTarget.kind === "search"
        ? body.current?.querySelector<HTMLInputElement>('input[type="search"]')
        : focusTarget.kind === "remove"
          ? removeButtons.current.get(focusTarget.key)
          : (removeButtons.current.get(focusTarget.key) ?? rowEls.current.get(focusTarget.key));
    el?.focus();
    // The focus has moved: forget the request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFocusTarget(null);
  }, [focusTarget, rows]);

  // Type-ahead (AC-01-10, as onboarding step 2): from 2 letters, after a short pause; only the latest answer shows.
  const q = query.trim();
  useEffect(() => {
    if (!longEnough(q)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .search(q, controller.signal)
        .then((answer) => setFound({ ...answer, query: q }))
        .catch(() => {
          // No suggestions; "Find this dish" still works.
          if (!controller.signal.aborted) setFound({ query: q, results: [], exact: false });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, q]);

  function show(next: readonly FavouriteScreenRow[]) {
    const sorted = byPosition(next);
    rowsRef.current = sorted;
    setRows(sorted);
    // Edit mode needs a favourite; an empty list ends it, so it never comes back on its own (DESIGN 6.9b).
    if (sorted.length === 0) setEditing(false);
  }

  /** Shows `next` at once and saves the one change; `confirm` runs after a good save (the toast). */
  function change(next: readonly FavouriteScreenRow[], input: FavouriteEdit, confirm: () => void): Promise<void> {
    setFailed(false);
    show(next);
    const mine = generation.current;
    queue.current = queue.current.then(async () => {
      // An earlier save failed after this change was made: it carries the failed change, so it is never sent.
      if (mine !== generation.current) return;
      let answer: Awaited<ReturnType<SaveFavourite>> | null = null;
      try {
        answer = await save(input);
      } catch {
        answer = null;
      }
      if (answer?.ok) {
        // The stored list as the server answers it, so the positions are the ones it wrote.
        const confirmed = answer.favourites.flatMap((slot) => {
          const card = cards.current.get(favouriteKey(slot.favourite));
          return card ? [{ ...card, position: slot.position }] : [];
        });
        stored.current = byPosition(confirmed);
        if (generation.current === mine && sameKeys(rowsRef.current, stored.current)) show(stored.current);
        confirm();
      } else {
        generation.current += 1;
        show(stored.current);
        setFailed(true);
        // The restored row is gone again: focus ends the 6.9a chain at the search field (DESIGN 6.9b).
        if (input.action === "undo") setFocusTarget({ kind: "search" });
      }
    });
    return queue.current;
  }

  /**
   * Adds a dish at the lowest free position (AC-05-42); a dish already a favourite is never added twice. `focusRow`
   * moves focus to the new row (DESIGN 6.9b), for an add whose control unmounts (a suggestion, "Find").
   */
  function add(card: FavouriteCard, focusRow = false) {
    const current = rowsRef.current;
    const key = favouriteKey(card.favourite);
    if (current.length >= MAX || current.some((r) => keyOf(r) === key)) return;
    cards.current.set(key, card);
    const taken = new Set(current.map((r) => r.position));
    const position = [1, 2, 3].find((p) => !taken.has(p)) ?? current.length + 1;
    if (focusRow) setFocusTarget({ kind: "row", key });
    return change([...current, { ...card, position }], { action: "add", favourite: card.favourite }, () =>
      toast.show({ message: FAVOURITES_SAVED }),
    );
  }

  /** Removes at once, with no confirmation (AC-05-42); `fromEdit` moves focus on per DESIGN 6.9a. */
  function remove(row: FavouriteScreenRow, fromEdit = false) {
    const current = rowsRef.current;
    const index = current.findIndex((r) => keyOf(r) === keyOf(row));
    if (index < 0) return;
    const next = current.filter((_, i) => i !== index);
    if (fromEdit) {
      const neighbour = next[index] ?? next[index - 1];
      setFocusTarget(neighbour ? { kind: "remove", key: keyOf(neighbour) } : { kind: "search" });
    }
    return change(next, { action: "remove", favourite: row.favourite }, () =>
      toast.show({ message: favouriteRemovedToast(row.name), onUndo: () => undo(row) }),
    );
  }

  /** Undo of a removal: back at its old position (AC-05-42). */
  function undo(row: FavouriteScreenRow) {
    const current = rowsRef.current;
    if (current.some((r) => keyOf(r) === keyOf(row)) || current.length >= MAX) return;
    const taken = new Set(current.map((r) => r.position));
    const position = taken.has(row.position) ? ([1, 2, 3].find((p) => !taken.has(p)) ?? row.position) : row.position;
    setFocusTarget({ kind: "row", key: keyOf(row) });
    return change([...current, { ...row, position }], { action: "undo", favourite: row.favourite, position: row.position }, () =>
      toast.show({ message: FAVOURITES_SAVED }),
    );
  }

  function addSuggestion(s: Suggestion) {
    setQuery("");
    setFound(null);
    void add(suggestionCard(s), true);
  }

  /** A lookup answer arrives later: the new row takes focus only when the pressed row is gone (focus on the body). */
  function focusLost() {
    return document.activeElement === null || document.activeElement === document.body;
  }

  /** "Find this dish": the AI lookup (08), with its pending, "Which one?" and failure rows (AC-01-12 to AC-01-14). */
  async function runLookup(text: string, pick: LookupPick | null) {
    setLookup({ status: "pending", text, pick });
    const answer = await api.lookup(text, pick);
    switch (answer.kind) {
      case "found":
        setLookup(null);
        void add(answer.card, focusLost());
        return;
      case "catalog":
        if (answer.suggestions.length === 1) {
          setLookup(null);
          void add(suggestionCard(answer.suggestions[0]!), focusLost());
          return;
        }
        setLookup({
          status: "choice",
          text,
          candidates: answer.suggestions.map((s) => ({ kind: "catalog", label: s.name, card: suggestionCard(s) })),
        });
        return;
      case "choice":
        setLookup({ status: "choice", text, candidates: answer.candidates });
        return;
      case "failed":
        setLookup({ status: "failed", text, pick });
    }
  }

  function findTyped(text: string) {
    setQuery("");
    setFound(null);
    void runLookup(text, null);
  }

  function pickCandidate(candidate: Candidate) {
    if (lookup?.status !== "choice") return;
    if (candidate.kind === "catalog") {
      setLookup(null);
      void add(candidate.card, true);
    } else void runLookup(lookup.text, candidate.pick);
  }

  const current = found && found.query === q ? found : null;
  // The suggestion list shows once the search for the typed text has answered (no empty list while it runs).
  const showSuggestions = canAdd && longEnough(q) && current !== null;

  return (
    <>
      <BackBar
        trailing={
          rows.length > 0 && (
            <Button variant="plain" className="justify-self-end" onClick={() => setEditing((e) => !e)}>
              {inEdit ? "Done" : "Edit"}
            </Button>
          )
        }
      />

      <div ref={body} className="mt-4 flex flex-col gap-6 pb-6">
        <div className="flex flex-col">
          {rows.length === 0 ? (
            <p className="p-4 text-footnote text-label-secondary">{NO_FAVOURITES}</p>
          ) : (
            <ListSection header="Your favourites">
              {rows.map((row) => {
                const key = keyOf(row);
                return (
                  <li
                    key={key}
                    ref={(el) => {
                      if (el) rowEls.current.set(key, el);
                      else rowEls.current.delete(key);
                    }}
                    tabIndex={-1}
                    className="group/row relative flex items-center gap-3 pl-4"
                  >
                    {inEdit && (
                      <button
                        ref={(el) => {
                          if (el) removeButtons.current.set(key, el);
                          else removeButtons.current.delete(key);
                        }}
                        type="button"
                        aria-label={`Remove ${row.name}`}
                        onClick={() => void remove(row, true)}
                        className="-ml-3 flex size-touch shrink-0 items-center justify-center text-destructive"
                      >
                        <Icon name="minus" className="size-5" strokeWidth={2.4} />
                      </button>
                    )}
                    <span className="flex shrink-0 items-center">
                      <Tile card={row} />
                    </span>
                    <span className="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 self-stretch border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0">
                      <span className="text-body text-label">{row.name}</span>
                      <PlaceLine place={row.place} variant={row.variantLabel} />
                    </span>
                  </li>
                );
              })}
            </ListSection>
          )}
          {failed && (
            <p role="alert" className="px-4 pt-1.5 text-footnote text-destructive">
              {FAVOURITES_SAVE_FAILED}
            </p>
          )}
        </div>

        {lookup && (
          <LookupRow
            lookup={lookup}
            onDismiss={() => setLookup(null)}
            onRetry={() => void runLookup(lookup.text, lookup.status === "choice" ? null : lookup.pick)}
            onPick={pickCandidate}
          />
        )}

        {canAdd && (
          <div className="flex flex-col gap-2">
            <input
              type="search"
              aria-label="Search dishes"
              placeholder="Search dishes"
              autoComplete="off"
              enterKeyHint="search"
              maxLength={100}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-9 w-full rounded-control bg-fill px-2 text-body text-label outline-none placeholder:text-label-secondary"
            />
            {showSuggestions && (
              <ul aria-label="Suggestions" className="overflow-hidden rounded-card bg-surface">
                {current.results.slice(0, 5).map((s) => (
                  <ListRow
                    key={s.dishId}
                    leading={<Tile card={suggestionCard(s)} />}
                    leadingSize="tile"
                    title={s.name}
                    subtitle={<PlaceLine place={s.place} variant={s.variantLabel} />}
                    onClick={() => addSuggestion(s)}
                  />
                ))}
                {!current.exact && (
                  <ListRow leading={<Icon name="plus" />} title={`Find “${q}”`} onClick={() => findTyped(q)} />
                )}
              </ul>
            )}
          </div>
        )}
      </div>
    </>
  );
}

const sameKeys = (a: readonly FavouriteScreenRow[], b: readonly FavouriteScreenRow[]) =>
  a.length === b.length && a.every((r) => b.some((s) => keyOf(s) === keyOf(r)));

/** A looked-up dish on its way (DESIGN 6.2 step 2 rows): pending, "Which one?" or failed; never a favourite yet. */
function LookupRow({
  lookup,
  onDismiss,
  onRetry,
  onPick,
}: {
  lookup: Lookup;
  onDismiss: () => void;
  onRetry: () => void;
  onPick: (candidate: Candidate) => void;
}) {
  let details: ReactNode;
  switch (lookup.status) {
    case "pending":
      details = (
        <span role="status" className="flex items-center gap-2 text-footnote text-label-secondary">
          <span
            aria-hidden="true"
            className="size-4 animate-spin rounded-capsule border-2 border-fill border-t-label-secondary"
          />
          Looking it up…
        </span>
      );
      break;
    case "choice":
      details = (
        <>
          <span className="text-footnote text-label-secondary">Which one?</span>
          <span className="mt-2 flex flex-wrap gap-2">
            {lookup.candidates.map((c, i) => (
              <Button key={`${c.label}-${i}`} variant="bordered-small" onClick={() => onPick(c)}>
                {c.label}
              </Button>
            ))}
          </span>
        </>
      );
      break;
    case "failed":
      details = (
        <>
          <span role="status" className="text-footnote text-label-secondary">
            We couldn&apos;t find this dish
          </span>
          <span className="flex gap-4">
            <Button variant="plain" onClick={onRetry}>
              Try again
            </Button>
          </span>
        </>
      );
      break;
  }
  return (
    <ul aria-label="Looking up" className="overflow-hidden rounded-card bg-surface">
      <li className="flex w-full items-center gap-3 pl-4">
        <span className="flex shrink-0 items-center">
          <EmptyTile />
        </span>
        <span className="flex min-h-14 min-w-0 flex-1 items-center gap-3 self-stretch py-3 pr-4">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
            <span className="text-body text-label">{lookup.text}</span>
            {details}
          </span>
          {lookup.status !== "pending" && (
            <Button variant="plain" aria-label={`Dismiss ${lookup.text}`} onClick={onDismiss}>
              Dismiss
            </Button>
          )}
        </span>
      </li>
    </ul>
  );
}
