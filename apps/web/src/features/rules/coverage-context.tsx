"use client";

import { createContext, useContext, type ReactNode } from "react";

import type { DietaryRule } from "../../engine/types";

import { FALLBACK_INCOMPLETE_RULES } from "./rules";

/**
 * The rules whose catalog coverage is still incomplete (AC-01-19), read on the server (src/server/rules/coverage.ts)
 * and handed to the rule controls through this provider, so the onboarding shell and My rules need no extra props.
 * Without a provider the rules AC-01-19 names are used (the footnote errs on the side of showing).
 */
const IncompleteCoverage = createContext<readonly DietaryRule[]>(FALLBACK_INCOMPLETE_RULES);

export function RulesCoverageProvider({
  incomplete,
  children,
}: {
  incomplete: readonly DietaryRule[];
  children: ReactNode;
}) {
  return <IncompleteCoverage.Provider value={incomplete}>{children}</IncompleteCoverage.Provider>;
}

export function useIncompleteCoverage(): readonly DietaryRule[] {
  return useContext(IncompleteCoverage);
}
