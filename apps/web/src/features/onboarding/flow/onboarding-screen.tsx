"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";

import { backOnboardingStep, finishOnboardingFlow, saveOnboardingStep } from "./actions";
import type { OnboardingAnswers, StepNumber } from "./answers";
import { OnboardingFlow, type OnboardingFlowActions } from "./onboarding-flow";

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
      finish: finishOnboardingFlow,
      onFinished: () => router.replace("/today"),
    }),
    [router],
  );
  return <OnboardingFlow initialStep={initialStep} initialAnswers={initialAnswers} actions={actions} />;
}
