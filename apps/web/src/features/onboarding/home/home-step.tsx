"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button, ErrorState, Icon, ListRow, ListSection, PlaceholderCard, PlaceMark } from "../../../ui";
import type { OnboardingAnswers } from "../flow/answers";
import type { StepBodyProps } from "../flow/steps";
import { fetchPlaces, type PlaceOption, type PlaceSearch } from "./place-search";

/**
 * Onboarding step 1 "Where's home?" (issue #55, feature 01, DESIGN 6.2), top to bottom: the optional first name
 * (AC-01-08), a "Search places" field, the "Selected" homes, each removable (AC-01-07), and the place list as
 * "{flag} {name}" rows with a checkmark when chosen (AC-01-05). Every name is the `places` table's display name as
 * the place search returns it (AC-01-06, AC-06-12); this screen never builds one. The bar's Continue and
 * "Skip for now" live in the flow shell (steps.tsx, AC-01-09).
 */

/** Wait this long after the last keystroke before asking the server. */
export const SEARCH_DELAY_MS = 150;

/** Continue needs at least one home; without one the user can only skip (AC-01-09). */
export function homeStepCanContinue(answers: OnboardingAnswers): boolean {
  return answers.homes.length > 0;
}

export function HomeStep({
  answers,
  onChange,
  search = fetchPlaces,
  askName = true,
}: StepBodyProps & {
  search?: PlaceSearch;
  /** False leaves out the first name field (the rating study collects no name, #78). */
  askName?: boolean;
}) {
  const nameId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  // Bumped by Try again: reloads the full list and repeats the current search.
  const [attempt, setAttempt] = useState(0);
  const [all, setAll] = useState<readonly PlaceOption[] | null>(null);
  const [matches, setMatches] = useState<{ text: string; places: readonly PlaceOption[] } | null>(null);
  const [failed, setFailed] = useState(false);
  // Every place seen so far, by code, so a chosen home keeps its name whatever the list shows.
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

  function setHome(code: string, on: boolean) {
    const others = answers.homes.filter((c) => c !== code);
    onChange({ homes: on ? [...others, code] : others });
  }

  function retry() {
    setFailed(false);
    setAttempt((n) => n + 1);
  }

  // While a new search is on its way the previous list stays, so rows do not jump.
  const shown = text === "" ? all : (matches?.places ?? all);
  const noMatch = text !== "" && matches?.text === text && matches.places.length === 0;
  const selected = answers.homes.flatMap((code) => known.get(code) ?? []);
  const chosen = new Set(answers.homes);

  return (
    <>
      {askName && (
        <section className="flex flex-col">
          <h2 className="px-4 pb-1.5 text-footnote text-label-secondary">Your name</h2>
          <div className="rounded-card bg-surface px-4">
            <label htmlFor={nameId} className="sr-only">
              First name (optional)
            </label>
            <input
              id={nameId}
              type="text"
              autoComplete="given-name"
              placeholder="First name (optional)"
              maxLength={80}
              value={answers.displayName}
              onChange={(e) => onChange({ displayName: e.target.value })}
              className="h-touch w-full bg-transparent text-body text-label outline-none placeholder:text-label-secondary"
            />
          </div>
        </section>
      )}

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

      {selected.length > 0 && (
        <ListSection header="Selected">
          {selected.map((p) => (
            <ListRow
              key={p.iso2}
              leading={<PlaceMark flag={p.flag} className="text-title-3" />}
              title={p.displayName}
              trailing={
                <button
                  type="button"
                  aria-label={`Remove ${p.displayName}`}
                  onClick={() => setHome(p.iso2, false)}
                  // -my-3 cancels the row padding, so the 44 px target does not make the row taller than a list row.
                  className="-my-3 -mr-2 flex size-touch items-center justify-center text-label-secondary"
                >
                  <Icon name="xmark" className="size-4" strokeWidth={2.4} />
                </button>
              }
            />
          ))}
        </ListSection>
      )}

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
                checked: chosen.has(p.iso2),
                onCheckedChange: (on) => setHome(p.iso2, on),
              }}
            />
          ))}
        </ListSection>
      )}
    </>
  );
}
