// Words fixed templates must never use (product rule 7: explain like a food writer, never like a model).
// Same list as AC-08-12 (generated reasons); the template tests check every phrase against it.
export const BANNED_TERMS: readonly RegExp[] = [
  /\bscore/,
  /\bpercent/,
  /%/,
  /\balgorithm/,
  /\bai\b/,
  /\bmodel/,
  /\bvector/,
  /\bmatch rate/,
  /\bexotic/,
  /\bstrange/,
  /\bweird/,
  /\bbizarre/,
  /\bsurprisingly/,
  /\bacquired taste/,
];
