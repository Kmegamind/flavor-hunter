/** The band-and-rank study set (owner decision 2026-12-20, AC-11-34): 20 distinct dishes, each described. */
import { describe, expect, it } from "vitest";

import { ANNOTATION_SET } from "./annotation-set";
import { STUDY_DISH_IDS, STUDY_SET } from "./study-set";

describe("STUDY_SET", () => {
  it("holds 20 distinct dishes, each with a description from the annotation set", () => {
    expect(STUDY_DISH_IDS).toHaveLength(20);
    expect(new Set(STUDY_DISH_IDS).size).toBe(20);
    expect(STUDY_SET.map((d) => d.dishId)).toEqual(STUDY_DISH_IDS);
    for (const d of STUDY_SET) expect(ANNOTATION_SET).toContain(d);
  });
});
