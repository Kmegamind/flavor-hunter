"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Button, Icon, ListRow, PlaceholderCard, PlaceMark } from "../../../ui";
import type { FavouriteAnswer } from "../flow/answers";
import type { StepBodyProps } from "../flow/steps";
import { httpFavouritesApi, suggestionCard, type FavouritesApi, type SearchAnswer, type Suggestion } from "./api";
import { favouriteKey, type FavouriteCard, type FavouritePlace } from "./card";
import {
  addPending,
  addResolved,
  canAddMore,
  favouritesOf,
  removeRow,
  resolveRow,
  updateRow,
  type Candidate,
  type LookupPick,
  type Row,
} from "./rows";
import { SwipeToRemove } from "./swipe-to-remove";

/**
 * Onboarding step 2 "Your top 3 dishes" (issue #56; feature 01 AC-01-10..15; DESIGN 6.2). A search field with up to 5
 * catalog suggestions and a "Find this dish" row; chosen dishes as rows with flavour words, a Remove button and
 * swipe-to-delete; looked-up dishes as rows that are pending, ask "Which one?" or failed, and never block adding
 * others. The search hides at 3 rows; the shell's Continue needs 3 chosen dishes (see ../flow/steps.tsx).
 */

/** Wait this long after the last keystroke before searching. */
export const SEARCH_DEBOUNCE_MS = 200;
export const MIN_QUERY_LETTERS = 2;

const sameFavourites = (a: readonly FavouriteAnswer[], b: readonly FavouriteAnswer[]) =>
  a.length === b.length && a.every((f, i) => favouriteKey(f) === favouriteKey(b[i]));

const longEnough = (q: string) => q.replace(/\s+/g, "").length >= MIN_QUERY_LETTERS;

/** The step as the flow shell mounts it (its Body), talking to the real routes. */
export function FavouritesStepBody(props: StepBodyProps) {
  return <FavouritesStep {...props} api={httpFavouritesApi} />;
}

export function FavouritesStep({ answers, onChange, api }: StepBodyProps & { api: FavouritesApi }) {
  const [rows, setRows] = useState<Row[]>([]);
  // The latest rows, read and changed synchronously: a tap and an arriving answer in the same tick both see each
  // other's change, so neither overwrites the other.
  const latest = useRef<Row[]>([]);
  const commit = useCallback((change: (prev: Row[]) => Row[]): Row[] => {
    const next = change(latest.current);
    if (next !== latest.current) {
      latest.current = next;
      setRows(next);
    }
    return next;
  }, []);
  // Saved favourites (resume, Back) are shown once their rows are read back.
  const [restore, setRestore] = useState<"loading" | "failed" | "done">(answers.favourites.length ? "loading" : "done");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<(SearchAnswer & { query: string }) | null>(null);
  const nextId = useRef(0);
  const newId = () => `row-${++nextId.current}`;
  const initial = useRef(answers.favourites);

  // Resume and Back: read the saved favourites' rows; a dish that is gone is dropped.
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  useEffect(() => {
    if (initial.current.length === 0) return;
    let live = true;
    api
      .cards(initial.current)
      .then((cards) => {
        if (!live) return;
        commit(() => cards.flatMap((c) => (c ? [{ id: newId(), status: "resolved" as const, card: c }] : [])));
        setRestore("done");
      })
      .catch(() => live && setRestore("failed"));
    return () => {
      live = false;
    };
  }, [api, commit, restoreAttempt]);

  // The shell keeps the answers: the chosen dishes, in row order.
  useEffect(() => {
    if (restore !== "done") return;
    const favourites = favouritesOf(rows);
    if (!sameFavourites(favourites, answers.favourites)) onChange({ favourites });
  }, [rows, restore, answers.favourites, onChange]);

  // Type-ahead (AC-01-10): from 2 letters, after a short pause; only the latest query's answer is shown.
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

  const isResolved = (id: string) => latest.current.some((r) => r.id === id && r.status === "resolved");

  /**
   * Row `id` becomes this catalog dish; the server's row (with flavour words, and the favourite_added event) follows.
   * A dish already chosen drops the row and is not sent again, so the event counts each favourite once.
   */
  const chooseCatalog = useCallback(
    (id: string, card: FavouriteCard) => {
      commit((prev) => resolveRow(prev, id, card));
      if (!isResolved(id) || !("dishId" in card.favourite)) return;
      void api.addCatalog(card.favourite.dishId).then((full) => full && commit((prev) => resolveRow(prev, id, full)));
    },
    [api, commit],
  );

  const runLookup = useCallback(
    async (id: string, text: string, pick: LookupPick | null) => {
      commit((prev) => updateRow(prev, id, { id, status: "pending", text, pick }));
      const answer = await api.lookup(text, pick);
      switch (answer.kind) {
        case "found": {
          commit((prev) => resolveRow(prev, id, answer.card));
          if (!isResolved(id)) return;
          // The flavour words come with the full row.
          api
            .cards([answer.card.favourite])
            .then(([full]) => full && commit((prev) => resolveRow(prev, id, full)))
            .catch(() => {});
          return;
        }
        case "catalog": {
          if (answer.suggestions.length === 1) return chooseCatalog(id, suggestionCard(answer.suggestions[0]));
          const candidates: Candidate[] = answer.suggestions.map((s) => ({
            kind: "catalog",
            label: s.name,
            card: suggestionCard(s),
          }));
          commit((prev) => updateRow(prev, id, { id, status: "choice", text, candidates }));
          return;
        }
        case "choice":
          commit((prev) => updateRow(prev, id, { id, status: "choice", text, candidates: answer.candidates }));
          return;
        case "failed":
          commit((prev) => updateRow(prev, id, { id, status: "failed", text, pick }));
      }
    },
    [api, commit, chooseCatalog],
  );

  function addSuggestion(s: Suggestion) {
    setQuery("");
    setFound(null);
    const card = suggestionCard(s);
    const id = newId();
    commit((prev) => addResolved(prev, id, card));
    if (isResolved(id)) chooseCatalog(id, card); // not when already chosen, or full
  }

  function findTyped(text: string) {
    setQuery("");
    setFound(null);
    const id = newId();
    commit((prev) => addPending(prev, id, text));
    if (latest.current.some((r) => r.id === id)) void runLookup(id, text, null);
  }

  function pickCandidate(row: Extract<Row, { status: "choice" }>, candidate: Candidate) {
    // Only while the row still asks "Which one?": a second tap does nothing.
    if (!latest.current.some((r) => r.id === row.id && r.status === "choice")) return;
    if (candidate.kind === "catalog") chooseCatalog(row.id, candidate.card);
    else void runLookup(row.id, row.text, candidate.pick);
  }

  const remove = (id: string) => commit((prev) => removeRow(prev, id));

  if (restore === "loading") return <PlaceholderCard lines={2} tile={false} />;
  if (restore === "failed") {
    return (
      <div className="flex flex-col items-center gap-1 text-center">
        <p className="text-subheadline text-label-secondary">We couldn&apos;t load your dishes.</p>
        <Button variant="plain" onClick={() => (setRestore("loading"), setRestoreAttempt((n) => n + 1))}>
          Try again
        </Button>
      </div>
    );
  }

  const showSuggestions = canAddMore(rows) && longEnough(q);
  const current = found && found.query === q ? found : null;

  return (
    <>
      {rows.length > 0 && <ChosenRows rows={rows} onRemove={remove} onRetry={runLookup} onPick={pickCandidate} />}

      {canAddMore(rows) && (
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
              {(current?.results ?? []).slice(0, 5).map((s) => (
                <ListRow
                  key={s.dishId}
                  leading={<Tile card={suggestionCard(s)} />}
                  leadingSize="tile"
                  title={s.name}
                  subtitle={<PlaceLine place={s.place} variant={s.variantLabel} />}
                  onClick={() => addSuggestion(s)}
                />
              ))}
              {!current?.exact && (
                <ListRow leading={<Icon name="plus" />} title={`Find “${q}”`} onClick={() => findTyped(q)} />
              )}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

function ChosenRows({
  rows,
  onRemove,
  onRetry,
  onPick,
}: {
  rows: readonly Row[];
  onRemove: (id: string) => void;
  onRetry: (id: string, text: string, pick: LookupPick | null) => void;
  onPick: (row: Extract<Row, { status: "choice" }>, candidate: Candidate) => void;
}) {
  const headerId = useId();
  return (
    <section className="flex flex-col">
      <h2 id={headerId} className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">
        Your dishes
      </h2>
      <ul aria-labelledby={headerId} className="overflow-hidden rounded-card bg-surface">
        {rows.map((row) => {
          const label = row.status === "resolved" ? row.card.name : row.text;
          return (
            <SwipeToRemove key={row.id} label={label} onRemove={() => onRemove(row.id)}>
              <RowBody row={row} label={label} onRemove={onRemove} onRetry={onRetry} onPick={onPick} />
            </SwipeToRemove>
          );
        })}
      </ul>
    </section>
  );
}

function RowBody({
  row,
  label,
  onRemove,
  onRetry,
  onPick,
}: {
  row: Row;
  label: string;
  onRemove: (id: string) => void;
  onRetry: (id: string, text: string, pick: LookupPick | null) => void;
  onPick: (row: Extract<Row, { status: "choice" }>, candidate: Candidate) => void;
}) {
  const removeButton = (
    <Button variant="plain" aria-label={`Remove ${label}`} onClick={() => onRemove(row.id)}>
      Remove
    </Button>
  );
  let leading: ReactNode;
  let details: ReactNode;
  switch (row.status) {
    case "resolved":
      leading = <Tile card={row.card} />;
      details = (
        <>
          <PlaceLine place={row.card.place} variant={row.card.variantLabel} />
          {row.card.words.length > 0 && (
            <span className="mt-1 flex flex-wrap gap-1">
              {row.card.words.map((w) => (
                <span key={w} className="inline-flex h-6 items-center rounded-capsule bg-fill px-2 text-caption-1 text-label">
                  {w}
                </span>
              ))}
            </span>
          )}
        </>
      );
      break;
    case "pending":
      leading = <EmptyTile />;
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
      leading = <EmptyTile />;
      details = (
        <>
          <span className="text-footnote text-label-secondary">Which one?</span>
          <span className="mt-2 flex flex-wrap gap-2">
            {row.candidates.map((c, i) => (
              <Button key={`${c.label}-${i}`} variant="bordered-small" onClick={() => onPick(row, c)}>
                {c.label}
              </Button>
            ))}
          </span>
        </>
      );
      break;
    case "failed":
      leading = <EmptyTile />;
      details = (
        <>
          <span role="status" className="text-footnote text-label-secondary">
            We couldn&apos;t find this dish
          </span>
          <span className="flex gap-4">
            <Button variant="plain" onClick={() => onRetry(row.id, row.text, row.pick)}>
              Try again
            </Button>
          </span>
        </>
      );
      break;
  }
  return (
    <div className="flex w-full items-center gap-3 bg-surface pl-4">
      <span className="flex shrink-0 items-center">{leading}</span>
      <span className="flex min-h-14 min-w-0 flex-1 items-center gap-3 self-stretch border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
          <span className="text-body text-label">{label}</span>
          {details}
        </span>
        {removeButton}
      </span>
    </div>
  );
}

/** "{flag} {place}" with the flag hidden from screen readers (the name follows), then a variant if any. */
export function PlaceLine({ place, variant }: { place: FavouritePlace | null; variant: string | null }) {
  if (!place && !variant) return null;
  return (
    <span className="text-footnote text-label-secondary">
      {place && (
        <>
          <PlaceMark flag={place.flag} />{" "}
        </>
      )}
      {place?.displayName}
      {place && variant ? " · " : ""}
      {variant}
    </span>
  );
}

/** Image tile (DESIGN 4.6): tinted from data until real photos exist. */
export function Tile({ card }: { card: FavouriteCard }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-tile-sm items-center justify-center rounded-control text-label-secondary"
      style={
        {
          "--tile-hue": card.tileHue,
          background: "hsl(var(--tile-hue) var(--tile-saturation) var(--tile-lightness))",
        } as CSSProperties
      }
    >
      <Icon name="fork.knife" className="size-5" />
    </span>
  );
}

export function EmptyTile() {
  return <span aria-hidden="true" className="flex size-tile-sm rounded-control bg-fill" />;
}
