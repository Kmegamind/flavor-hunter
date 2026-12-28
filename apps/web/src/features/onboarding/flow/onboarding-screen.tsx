"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";

import { fetchSwipeApi } from "../../swipe/stack/swipe-screen";
import { TODAY_START_HREF } from "../../today/start";
import { httpFavouritesApi } from "../favourites/api";

import {
  backOnboardingStep,
  buildMyTasteAction,
  completeOnboardingAction,
  loadOnboardingStackAction,
  revealTagsAction,
  saveOnboardingStep,
} from "./actions";
import type { OnboardingAnswers, StepNumber } from "./answers";
import { OnboardingFlow, type OnboardingFlowActions } from "./onboarding-flow";

/** Where "Show my picks" goes (AC-01-23): Today, loading picks at once. */
export const TODAY_AFTER_ONBOARDING = TODAY_START_HREF;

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
      // The step-5 stack (AC-01-24) talks to /api/swipe like the Swipe tab.
      swipeApi: fetchSwipeApi,
      loadStack: loadOnboardingStackAction,
      revealTags: revealTagsAction,
      cards: (favourites) => httpFavouritesApi.cards(favourites),
      complete: completeOnboardingAction,
      // Today opens with Hungry selected (its default, AC-02-01) and starts loading picks at once (AC-02-03).
      onFinished: () => router.replace(TODAY_AFTER_ONBOARDING),
    }),
    [router],
  );
  return <OnboardingFlow initialStep={initialStep} initialAnswers={initialAnswers} actions={actions} />;
}
