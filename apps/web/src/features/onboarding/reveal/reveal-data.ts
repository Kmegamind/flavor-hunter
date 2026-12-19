/**
 * What the reveal shows after "Build my taste" (issue #62, AC-01-21), as the server returns it. Shared by the server
 * (src/server/onboarding/finish.ts) and the reveal screen, so no server-only code here. The three favourite rows come
 * from POST /api/favourites/cards, the same rows step 2 shows.
 */
export interface RevealData {
  /** The first name, or null for neutral wording ("You're a…", AC-01-08). */
  readonly displayName: string | null;
  /** 1-3 identity tags from the new profile snapshot (feature 05, AC-05-02). */
  readonly tags: readonly string[];
}

/** The reveal's large title (AC-01-21). */
export function revealTitle(displayName: string | null): string {
  return displayName ? `${displayName}, you're a…` : "You're a…";
}
