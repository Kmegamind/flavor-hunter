import "server-only";

import type { CatalogSnapshot } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import type { EventStore } from "../events/log-event";
import { studyRules, type StudyProfileStore } from "./profile";

/**
 * Eligibility dependencies for one rater of the rating study (issue #78, AC-11-31): the same entry point every app
 * surface uses (getEligibleDishes, surface "study"), with the rater's study id in place of a user id. `studyId` must
 * already be checked against the rater's cookie (currentParticipant), so the "session" is exactly that rater; their
 * rules come from their own study_profiles row, and a rater without a row fails closed (no dishes).
 */
export function studyEligibilityDeps(
  studyId: string,
  profiles: StudyProfileStore,
  catalog: () => Promise<CatalogSnapshot>,
  events: EventStore,
): EligibilityDeps {
  return {
    sessionUserId: async () => studyId,
    async userRules(id) {
      const profile = await profiles.read(id);
      if (!profile) throw new Error("the rater has no study answers: their rules cannot be read");
      return studyRules(profile);
    },
    catalog,
    events,
  };
}
