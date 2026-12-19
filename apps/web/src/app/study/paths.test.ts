/** Issue #95: the annotation link leads through consent and the questions on to annotation, not the rating step. */
import { describe, expect, it } from "vitest";

import { afterQuestionsPath, withAnnotate } from "./paths";

describe("study paths", () => {
  it("leads to annotation only when the link asked for it", () => {
    expect(afterQuestionsPath("annotate")).toBe("/study/annotate");
    expect(afterQuestionsPath(undefined)).toBe("/study/rate");
    expect(afterQuestionsPath(["annotate", "x"])).toBe("/study/rate");
    expect(afterQuestionsPath("elsewhere")).toBe("/study/rate");
  });

  it("marks a study path as part of the annotation link", () => {
    expect(withAnnotate("/study/start")).toBe("/study/start?next=annotate");
  });
});
