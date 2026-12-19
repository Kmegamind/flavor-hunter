/**
 * Issue #95 (AC-11-21, AC-11-34): the 40 annotation dishes are the planned human-annotation sample
 * (analysis/dim_audit/outputs/planned_human_annotation_sample_40.csv), each with a neutral one-line description.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ANNOTATION_SET } from "./annotation-set";

const SAMPLE_CSV = join(__dirname, "../../../../../../analysis/dim_audit/outputs/planned_human_annotation_sample_40.csv");

/** Taste, texture and temperature words a neutral description must not use (they would anchor the rater). */
const FLAVOUR_WORDS =
  /\b(sweet\w*|salt(y|ier|iest)|sour\w*|tangy|spic(y|ier|iest)|savou?ry|umami|rich|bitter\w*|funky|pungent|creamy|crisp\w*|crunch\w*|chewy|tender|soft|hard|sticky|hot|cold|chilled|frozen|warm|refreshing|delicious|tasty|flavou?rful|mild|fiery)\b/i;

describe("ANNOTATION_SET", () => {
  it("is exactly the 40 dishes of the planned sample", () => {
    const ids = readFileSync(SAMPLE_CSV, "utf8")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => line.split(",")[0]);
    expect(ids).toHaveLength(40);
    expect(ANNOTATION_SET.map((d) => d.dishId).sort()).toEqual([...ids].sort());
  });

  it("describes every dish in one neutral line, with no taste, texture or temperature words", () => {
    for (const d of ANNOTATION_SET) {
      expect(d.description.length, d.dishId).toBeGreaterThan(10);
      expect(d.description.length, d.dishId).toBeLessThanOrEqual(140);
      expect(d.description, d.dishId).not.toContain("\n");
      expect(d.description, d.dishId).not.toMatch(FLAVOUR_WORDS);
    }
  });
});
