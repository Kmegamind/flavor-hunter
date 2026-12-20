/**
 * Issue #95 (AC-11-34): the annotation order is a seeded shuffle per rater. The seed comes from the rater's random
 * study id, so the same rater always gets the same order (resume) and different raters get different orders.
 */
import { describe, expect, it } from "vitest";

import { annotationOrder, annotationSeed } from "./order";

const IDS = Array.from({ length: 40 }, (_, i) => `D-${i}`);
const A = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";
const B = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("annotationOrder (AC-11-34)", () => {
  it("is a permutation of the dishes", () => {
    expect([...annotationOrder(A, IDS)].sort()).toEqual([...IDS].sort());
  });

  it("is the same for the same rater", () => {
    expect(annotationOrder(A, IDS)).toEqual(annotationOrder(A, IDS));
  });

  it("differs between raters", () => {
    expect(annotationSeed(A)).not.toBe(annotationSeed(B));
    expect(annotationOrder(A, IDS)).not.toEqual(annotationOrder(B, IDS));
  });

  it("does not depend on the order the dishes come in", () => {
    expect(annotationOrder(A, [...IDS].reverse())).toEqual(annotationOrder(A, IDS));
  });
});
