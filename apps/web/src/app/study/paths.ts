/** The rating study screens (issue #77). The study cookie is scoped to `consent`, the root of them all. */
export const STUDY_PATHS = {
  consent: "/study",
  start: "/study/start",
  rate: "/study/rate",
  withdraw: "/study/withdraw",
  withdrawn: "/study/withdrawn",
} as const;
