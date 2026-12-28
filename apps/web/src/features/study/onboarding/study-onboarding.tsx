"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";

import { FavouritesStep } from "../../onboarding/favourites/favourites-step";
import { STEP_COUNT, type OnboardingAnswers, type StepNumber } from "../../onboarding/flow/answers";
import { OnboardingFlow, type OnboardingFlowActions } from "../../onboarding/flow/onboarding-flow";
import { STEPS, type StepBodyProps, type StepDefinition } from "../../onboarding/flow/steps";
import { HomeStep } from "../../onboarding/home/home-step";
import { studyFavouritesApi, studyPlaceSearch } from "./study-api";

/**
 * The rating study's onboarding questions (issue #78, AC-11-30): the four onboarding steps of 01 with the same
 * components, titles and rules, so the models get exactly the input a real user gives. Only the wiring differs: the
 * searches go to the study's routes, step 1 asks no name (the study collects none), "Skip for now" carries no
 * My Taste note, and the last button opens the rating step.
 */

function StudyHomeStep(props: StepBodyProps) {
  return <HomeStep {...props} search={studyPlaceSearch} askName={false} />;
}

function StudyFavouritesStep(props: StepBodyProps) {
  return <FavouritesStep {...props} api={studyFavouritesApi} />;
}

export const STUDY_STEPS: Readonly<Record<StepNumber, StepDefinition>> = {
  1: {
    ...STEPS[1],
    Body: StudyHomeStep,
    secondary: STEPS[1].secondary && { label: STEPS[1].secondary.label, shown: STEPS[1].secondary.shown },
  },
  2: { ...STEPS[2], Body: StudyFavouritesStep },
  3: STEPS[3],
  4: { ...STEPS[4], primaryLabel: "Start rating" },
};

/** What the study onboarding asks the server (server actions in the app, fakes in tests). */
export interface StudyOnboardingActions {
  save: OnboardingFlowActions["save"];
  back: OnboardingFlowActions["back"];
  finish: OnboardingFlowActions["finish"];
}

export function StudyOnboarding({
  initialStep,
  initialAnswers,
  actions,
  ratePath,
}: {
  initialStep: StepNumber;
  initialAnswers: OnboardingAnswers;
  actions: StudyOnboardingActions;
  /** Where the rating step lives. */
  ratePath: string;
}) {
  const router = useRouter();
  const flowActions = useMemo<OnboardingFlowActions>(
    () => ({ ...actions, onFinished: () => router.replace(ratePath) }),
    [actions, router, ratePath],
  );
  return (
    <OnboardingFlow
      initialStep={initialStep}
      initialAnswers={initialAnswers}
      actions={flowActions}
      steps={STUDY_STEPS}
      // The study has no step 5 (no card stack): its bar reads "Step n of 4" (AC-11-30).
      shownSteps={STEP_COUNT}
    />
  );
}
