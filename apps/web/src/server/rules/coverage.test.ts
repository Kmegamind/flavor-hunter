/**
 * Issue #57, AC-01-19 [safety]: which rules get the "We're still checking dishes for this" footnote. A rule's
 * coverage is incomplete while most catalog mains are still `unknown` for it (the same share dq_summary highlights).
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import type { DietaryRule, DietaryStatus, Dish } from "../../engine/types";

import { FALLBACK_INCOMPLETE_RULES, incompleteCoverageRules, loadIncompleteCoverageRules } from "./coverage";

function mains(n: number, rule: DietaryRule, status: DietaryStatus, id: string): Dish[] {
  return Array.from({ length: n }, (_, i) =>
    makeDish({ dishId: `${id}-${i}/ref`, mealRole: "main", dietary: { [rule]: status } }),
  );
}

describe("incompleteCoverageRules (AC-01-19)", () => {
  it("lists a rule when more than half of the mains are unknown for it", () => {
    const dishes = [...mains(6, "shellfish_free", "unknown", "A"), ...mains(4, "shellfish_free", "compatible", "B")];
    expect(incompleteCoverageRules(dishes)).toEqual(["shellfish_free"]);
  });

  it("does not list a rule at exactly half, or when most mains are known", () => {
    const half = [...mains(5, "egg_free", "unknown", "A"), ...mains(5, "egg_free", "not_compatible", "B")];
    expect(incompleteCoverageRules(half)).toEqual([]);
  });

  it("counts mains only: snacks and desserts do not change the share", () => {
    const dishes = [
      ...mains(2, "soy_free", "unknown", "A"),
      ...mains(3, "soy_free", "compatible", "B"),
      ...Array.from({ length: 10 }, (_, i) =>
        makeDish({ dishId: `S-${i}/ref`, mealRole: "snack", dietary: { soy_free: "unknown" } }),
      ),
    ];
    expect(incompleteCoverageRules(dishes)).toEqual([]);
  });

  it("lists several rules in the canonical rule order", () => {
    const dishes = Array.from({ length: 4 }, (_, i) =>
      makeDish({ dishId: `M-${i}/ref`, dietary: { soy_free: "unknown", egg_free: "unknown", shellfish_free: "unknown" } }),
    );
    expect(incompleteCoverageRules(dishes)).toEqual(["egg_free", "shellfish_free", "soy_free"]);
  });

  it("with no mains at all, falls back to Shellfish, Eggs and Soy (the rules AC-01-19 names)", () => {
    expect(incompleteCoverageRules([])).toEqual(FALLBACK_INCOMPLETE_RULES);
    expect([...FALLBACK_INCOMPLETE_RULES].sort()).toEqual(["egg_free", "shellfish_free", "soy_free"]);
  });
});

describe("loadIncompleteCoverageRules", () => {
  it("reads the catalog snapshot", async () => {
    const dishes = mains(3, "sesame_free", "unknown", "A");
    expect(await loadIncompleteCoverageRules(async () => ({ dishes }))).toEqual(["sesame_free"]);
  });

  it("falls back to Shellfish, Eggs and Soy when the catalog cannot be read (never fails the page)", async () => {
    const rules = await loadIncompleteCoverageRules(async () => {
      throw new Error("catalog down");
    });
    expect(rules).toEqual(FALLBACK_INCOMPLETE_RULES);
  });
});
