/**
 * Toast words for Eat this (docs/features/02-today.md AC-02-23, AC-02-25; 06-passport.md AC-06-04, AC-06-15).
 * The place name and flag come from the places table via the server's answer (AC-06-12); a place may have no flag.
 */

export const COULDNT_SAVE = "Couldn't save. Try again.";
export const COULDNT_UNDO = "Couldn't undo. Try again.";

export interface StampFacts {
  readonly firstStamp: boolean;
  readonly firstForPlace: boolean;
  readonly place: { readonly displayName: string; readonly flag: string | null } | null;
}

/**
 * "Stamped! {flag} First stamp from {place}." for the first stamp from a place that is not the user's first stamp
 * ever; otherwise "Stamped! {Dish} added to your Passport." (AC-06-04).
 */
export function stampToastMessage(facts: StampFacts, dishName: string): string {
  if (facts.firstForPlace && !facts.firstStamp && facts.place) {
    const flag = facts.place.flag ? `${facts.place.flag} ` : "";
    return `Stamped! ${flag}First stamp from ${facts.place.displayName}.`;
  }
  return `Stamped! ${dishName} added to your Passport.`;
}

/** "You're now a {level name}." with "an" before a vowel (AC-06-15). */
export function levelUpToastMessage(levelName: string): string {
  const article = /^[aeiou]/i.test(levelName) ? "an" : "a";
  return `You're now ${article} ${levelName}.`;
}
