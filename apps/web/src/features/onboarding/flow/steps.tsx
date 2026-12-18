"use client";

import type { ComponentType } from "react";

import { FavouritesStepBody } from "../favourites/favourites-step";
import { HomeStep, homeStepCanContinue } from "../home/home-step";
import { HeatStepBody, RulesStepBody } from "../rules/rules-steps";

import type { OnboardingAnswers, StepNumber } from "./answers";

/**
 * The four onboarding steps (feature 01, DESIGN 6.2) as the flow shell sees them: step 1 issue 55
 * (src/features/onboarding/home/), step 2 issue 56 (favourites/), steps 3-4 issue 57 (rules/). Each step sets its
 * `Body` (and `canContinue` / `secondary` where its criteria need them); the shell, saving, Back and resume are
 * shared.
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
  /** The step's plain button under the primary one (step 1 "Skip for now", AC-01-09); it saves the step too. */
  readonly secondary?: SecondaryAction;
  readonly Body: ComponentType<StepBodyProps>;
}

export interface SecondaryAction {
  readonly label: string;
  /** Whether the button shows for these answers. */
  readonly shown: (answers: OnboardingAnswers) => boolean;
  /** A one-line note shown on the next step after this button was used. */
  readonly note?: string;
}

/** AC-01-09: the note on step 2 after "Skip for now". */
export const NO_HOME_NOTE = "No home set, so we won't promise a taste of home. You can add one in My Taste.";

export const STEPS: Readonly<Record<StepNumber, StepDefinition>> = {
  1: {
    step: 1,
    title: "Where's home?",
    primaryLabel: "Continue",
    canContinue: homeStepCanContinue,
    secondary: { label: "Skip for now", shown: (answers) => !homeStepCanContinue(answers), note: NO_HOME_NOTE },
    Body: HomeStep,
  },
  // Step 2 (#56): exactly three favourites before Continue (AC-01-15).
  2: {
    step: 2,
    title: "Your top 3 dishes",
    primaryLabel: "Continue",
    canContinue: (answers) => answers.favourites.length === 3,
    Body: FavouritesStepBody,
  },
  3: { step: 3, title: "Anything you can't eat?", primaryLabel: "Continue", Body: RulesStepBody },
  4: { step: 4, title: "How do you handle heat?", primaryLabel: "Build my taste", Body: HeatStepBody },
};
