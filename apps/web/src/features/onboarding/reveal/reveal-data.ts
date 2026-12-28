/**
 * What the reveal shows after "Build my taste" (issue #62, AC-01-21), as the server returns it. Shared by the server
 * (src/server/onboarding/finish.ts) and the reveal screen, so no server-only code here. The three favourite rows come
 * from POST /api/favourites/cards, the same rows step 2 shows.
 */
export interface RevealData {
  /** The first name, or null (AC-01-08); the reveal title does not use it (AC-01-21). */
  readonly displayName: string | null;
  /** Taste-profile tags that already meet the evidence rule (AC-12-19), often none; never an identity tag (AC-01-21). */
  readonly tags: readonly string[];
}

/** The reveal's large title (AC-01-21): the same with or without a first name; no label of the person (05). */
export const REVEAL_TITLE = "Your starting dishes";
