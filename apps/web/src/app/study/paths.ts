/** The rating study screens (issue #77). The study cookie is scoped to `consent`, the root of them all. */
export const STUDY_PATHS = {
  consent: "/study",
  start: "/study/start",
  rate: "/study/rate",
  annotate: "/study/annotate",
  withdraw: "/study/withdraw",
  withdrawn: "/study/withdrawn",
} as const;

/**
 * Annotation mode (issue #95): the annotation link is `/study/annotate`. A rater who has not consented or answered
 * the questions yet is sent on with `?next=annotate`, so consent and the questions lead to annotation instead of
 * the rating step.
 */
export const NEXT_PARAM = "next";
const ANNOTATE = "annotate";

/** Where the questions lead: annotation when the link asked for it, the rating step otherwise. */
export function afterQuestionsPath(next: string | string[] | undefined): string {
  return next === ANNOTATE ? STUDY_PATHS.annotate : STUDY_PATHS.rate;
}

/** A study path that keeps the annotation link's `next` on the way. */
export const withAnnotate = (path: string) => `${path}?${NEXT_PARAM}=${ANNOTATE}`;
