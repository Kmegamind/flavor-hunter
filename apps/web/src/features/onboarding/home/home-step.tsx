"use client";

import { useId } from "react";

import { Icon, ListRow, ListSection, PlaceMark } from "../../../ui";
import type { OnboardingAnswers } from "../flow/answers";
import type { StepBodyProps } from "../flow/steps";
import { PlacePicker } from "./place-picker";
import { fetchPlaces, type PlaceSearch } from "./place-search";

/**
 * Onboarding step 1 "Where's home?" (issue #55, feature 01, DESIGN 6.2), top to bottom: the optional first name
 * (AC-01-08), a "Search places" field, the "Selected" homes, each removable (AC-01-07), and the place list as
 * "{flag} {name}" rows with a checkmark when chosen (AC-01-05). The field and the list are the shared place picker
 * (./place-picker.tsx); every name is the `places` table's display name as the place search returns it (AC-01-06,
 * AC-06-12); this screen never builds one. The bar's Continue and "Skip for now" live in the flow shell (steps.tsx,
 * AC-01-09).
 */

export { SEARCH_DELAY_MS } from "./place-picker";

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

  function setHome(code: string, on: boolean) {
    const others = answers.homes.filter((c) => c !== code);
    onChange({ homes: on ? [...others, code] : others });
  }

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

      <PlacePicker
        chosen={answers.homes}
        onToggle={(p, on) => setHome(p.iso2, on)}
        search={search}
        between={(known) => {
          const selected = answers.homes.flatMap((code) => known.get(code) ?? []);
          return (
            selected.length > 0 && (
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
            )
          );
        }}
      />
    </>
  );
}
