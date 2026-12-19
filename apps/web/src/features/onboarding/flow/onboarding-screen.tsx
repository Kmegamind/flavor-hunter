"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";

import { httpFavouritesApi } from "../favourites/api";

import { backOnboardingStep, buildMyTasteAction, completeOnboardingAction, saveOnboardingStep } from "./actions";
import type { OnboardingAnswers, StepNumber } from "./answers";
import { OnboardingFlow, type OnboardingFlowActions } from "./onboarding-flow";

/** Where "Show my picks" goes (AC-01-23). */
export const TODAY_AFTER_ONBOARDING = "/today";

/** The onboarding flow wired to its server actions; when onboarding is finished it lands on Today. */
export function OnboardingScreen({
  initialStep,
  initialAnswers,
}: {
  initialStep: StepNumber;
  initialAnswers: OnboardingAnswers;
}) {
  const router = useRouter();
  const actions = useMemo<OnboardingFlowActions>(
    () => ({
      save: saveOnboardingStep,
      back: backOnboardingStep,
      finish: buildMyTasteAction,
      cards: (favourites) => httpFavouritesApi.cards(favourites),
      complete: completeOnboardingAction,
      // Today opens with Hungry selected (its default, AC-02-01) and loads picks (feature 02).
      onFinished: () => router.replace(TODAY_AFTER_ONBOARDING),
    }),
    [router],
  );
  return <OnboardingFlow initialStep={initialStep} initialAnswers={initialAnswers} actions={actions} />;
}
