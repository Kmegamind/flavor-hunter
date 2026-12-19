/**
 * The annotation order (issue #95, AC-11-34): a seeded shuffle per rater. The seed is derived from the rater's random
 * study id (FNV-1a), so it needs no column of its own: the order is the same on every visit (the session resumes),
 * differs between raters, and the analysis can recompute it from the study id alone.
 */

/** 32-bit FNV-1a hash of the study id: the rater's shuffle seed. */
export function annotationSeed(studyId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < studyId.length; i++) {
    h ^= studyId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: the same seed always gives the same sequence (as in src/server/study/sample.ts). */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The rater's dish order: the dish ids sorted, then shuffled (Fisher-Yates) with the rater's seed. */
export function annotationOrder(studyId: string, dishIds: readonly string[]): string[] {
  const rand = seededRandom(annotationSeed(studyId));
  const out = [...dishIds].sort();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
