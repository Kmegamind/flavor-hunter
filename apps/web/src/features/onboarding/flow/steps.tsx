"use client";

import { useId, type ComponentType } from "react";

import { FavouritesStepBody } from "../favourites/favourites-step";
import type { OnboardingAnswers, StepNumber } from "./answers";

/**
 * The four onboarding steps (feature 01, DESIGN 6.2) as the flow shell sees them. Each step's body is a stub until
 * its issue fills it: step 1 #55 (src/features/onboarding/home/), step 2 #56 (favourites/), steps 3-4 #57 (rules/).
 * A step issue replaces its `Body` (and sets `canContinue` / `secondary` where its criteria need them); the shell,
 * saving, Back and resume stay as they are.
 */

export interface StepBodyProps {
  readonly answers: OnboardingAnswers;
  /** Change some answers; the shell keeps them for Back and sends the step's own answers on Continue. */
  readonly onChange: (patch: Partial<OnboardingAnswers>) => void;
}

export interface StepDefinition {
  readonly step: StepNumber;
  readonly title: string;
  readonly primaryLabel: string;
  /** False keeps the primary button disabled (e.g. step 2 until three favourites, AC-01-15). Default: enabled. */
  readonly canContinue?: (answers: OnboardingAnswers) => boolean;
  readonly Body: ComponentType<StepBodyProps>;
}

/** Step 1 stub: the optional first name only (AC-01-08); #55 adds the place search and selection. */
function HomeStepStub({ answers, onChange }: StepBodyProps) {
  const id = useId();
  return (
    <section className="flex flex-col">
      <h2 className="px-4 pb-1.5 text-footnote text-label-secondary">Your name</h2>
      <div className="rounded-card bg-surface px-4">
        <label htmlFor={id} className="sr-only">
          First name (optional)
        </label>
        <input
          id={id}
          type="text"
          autoComplete="given-name"
          placeholder="First name (optional)"
          maxLength={80}
          value={answers.displayName}
          onChange={(e) => onChange({ displayName: e.target.value })}
          className="h-touch w-full bg-transparent text-body text-label outline-none"
        />
      </div>
    </section>
  );
}

/** Steps 3-4 stubs: no controls yet; their answers keep what is saved (or the defaults). */
function EmptyStepStub() {
  return null;
}

export const STEPS: Readonly<Record<StepNumber, StepDefinition>> = {
  1: { step: 1, title: "Where's home?", primaryLabel: "Continue", Body: HomeStepStub },
  // Step 2 (#56): exactly three favourites before Continue (AC-01-15).
  2: {
    step: 2,
    title: "Your top 3 dishes",
    primaryLabel: "Continue",
    canContinue: (answers) => answers.favourites.length === 3,
    Body: FavouritesStepBody,
  },
  3: { step: 3, title: "Anything you can't eat?", primaryLabel: "Continue", Body: EmptyStepStub },
  4: { step: 4, title: "How do you handle heat?", primaryLabel: "Build my taste", Body: EmptyStepStub },
};
