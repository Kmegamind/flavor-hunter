"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Button, ErrorState, Icon, ListRow, ListSection, PlaceholderCard, PlaceMark } from "../../../ui";
import { fetchPlaces, type PlaceOption, type PlaceSearch } from "./place-search";

/**
 * The place picker of onboarding step 1 (issue #55, AC-01-05, AC-01-06; DESIGN 6.2 step 1), shared with the Home
 * screen of My Taste (issue 288, AC-05-32, DESIGN 6.9a): a "Search places" field and the place list as
 * "{flag} {name}" rows with a checkmark on each chosen place. Every name is the `places` table's display name as the
 * place search returns it (AC-06-12); this component never builds one. `between` renders between the field and the
 * list (onboarding's "Selected" group) and gets every place seen so far, by code.
 */

/** Wait this long after the last keystroke before asking the server. */
export const SEARCH_DELAY_MS = 150;

export function PlacePicker({
  chosen,
  onToggle,
  search = fetchPlaces,
  between,
}: {
  /** ISO codes of the chosen places. */
  chosen: readonly string[];
  /** A row was tapped: `on` is true when the place was not chosen. */
  onToggle: (place: PlaceOption, on: boolean) => void;
  search?: PlaceSearch;
  between?: (known: ReadonlyMap<string, PlaceOption>) => ReactNode;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  // Bumped by Try again: reloads the full list and repeats the current search.
  const [attempt, setAttempt] = useState(0);
  const [all, setAll] = useState<readonly PlaceOption[] | null>(null);
  const [matches, setMatches] = useState<{ text: string; places: readonly PlaceOption[] } | null>(null);
  const [failed, setFailed] = useState(false);
  // Every place seen so far, by code, so a chosen place keeps its name whatever the list shows.
  const [known, setKnown] = useState<ReadonlyMap<string, PlaceOption>>(() => new Map());

  const remember = useCallback((places: readonly PlaceOption[]) => {
    setKnown((prev) => {
      const next = new Map(prev);
      for (const p of places) next.set(p.iso2, p);
      return next;
    });
  }, []);

  // The full list (empty text): what shows before typing, and the names of saved homes on resume.
  useEffect(() => {
    const ctrl = new AbortController();
    search("", ctrl.signal).then(
      (places) => {
        setAll(places);
        remember(places);
      },
      () => {
        if (!ctrl.signal.aborted) setFailed(true);
      },
    );
    return () => ctrl.abort();
  }, [search, remember, attempt]);

  const text = query.trim();
  useEffect(() => {
    if (text === "") return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      search(text, ctrl.signal).then(
        (places) => {
          setMatches({ text, places });
          remember(places);
        },
        () => {
          if (!ctrl.signal.aborted) setFailed(true);
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [text, search, remember, attempt]);

  function retry() {
    setFailed(false);
    setAttempt((n) => n + 1);
  }

  // While a new search is on its way the previous list stays, so rows do not jump.
  const shown = text === "" ? all : (matches?.places ?? all);
  const noMatch = text !== "" && matches?.text === text && matches.places.length === 0;
  const chosenSet = new Set(chosen);

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-control bg-fill px-2 text-label-secondary">
          <Icon name="magnifyingglass" className="size-4" />
          <input
            ref={searchRef}
            type="search"
            aria-label="Search places"
            placeholder="Search places"
            autoComplete="off"
            enterKeyHint="search"
            maxLength={100}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            className="h-full min-w-0 flex-1 bg-transparent text-body text-label outline-none placeholder:text-label-secondary"
          />
        </div>
        {(focused || query !== "") && (
          <Button
            variant="plain"
            // Keep focus on the field until the tap lands, so the button does not vanish under the finger.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery("");
              searchRef.current?.blur();
            }}
          >
            Cancel
          </Button>
        )}
      </div>

      {between?.(known)}

      {failed ? (
        <ErrorState message="We couldn't load the places. Check your connection and try again." onRetry={retry} />
      ) : shown === null ? (
        <PlaceholderCard lines={4} tile={false} />
      ) : noMatch ? (
        <p role="status" className="px-4 text-footnote text-label-secondary">
          No places match “{text}”.
        </p>
      ) : (
        <ListSection header="Places">
          {shown.map((p) => (
            <ListRow
              key={p.iso2}
              leading={<PlaceMark flag={p.flag} className="text-title-3" />}
              title={p.displayName}
              selection={{
                kind: "checkbox",
                checked: chosenSet.has(p.iso2),
                onCheckedChange: (on) => onToggle(p, on),
              }}
            />
          ))}
        </ListSection>
      )}
    </>
  );
}
