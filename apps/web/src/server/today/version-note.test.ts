/**
 * Issue #300 (AC-02-14): a Today pick carries the version line (the version's `variant_label` and `version_note`) only
 * when the dish's concept has more than one shown version.
 *
 * Interface: `TodayDishView.version: { label: string | null; note: string | null } | null`, set by `dishView`:
 * - null when `Dish.conceptVersionCount` is 1 or absent (a single-version concept shows no version line);
 * - null when both the label and the note are null (nothing to show);
 * - otherwise `{ label: dish.variantLabel, note: dish.versionNote }`, a null note staying null (no empty line).
 * Dietary safety for Today is unchanged and covered by picks.test.ts, picks-engine.test.ts and
 * ../catalog/relabel-pending.test.ts; the case below checks that a multi-version sibling that breaks a rule still
 * never reaches a pick.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { eligible } from "../../engine/eligibility/eligibility";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import type { Dish } from "../../engine/types";
import { dishView } from "./picks";

const versioned = (over: Record<string, unknown> = {}): Dish =>
  makeDish({
    dishId: "SYN-010/egg",
    conceptId: "SYN-010",
    canonicalName: "Synthetic fried rice",
    variantLabel: "With egg",
    versionNote: "Wok-tossed with a whole egg.",
    conceptVersionCount: 2,
    ...over,
  } as Parameters<typeof makeDish>[0]);

describe("dishView version line (#300, AC-02-14)", () => {
  it("carries the label and the note when the concept has more than one version", () => {
    expect(dishView(versioned()).version).toEqual({ label: "With egg", note: "Wok-tossed with a whole egg." });
    expect(dishView(versioned({ conceptVersionCount: 3 })).version).toEqual({
      label: "With egg",
      note: "Wok-tossed with a whole egg.",
    });
  });

  it("is null for a single-version concept, even when the row has a label and a note", () => {
    expect(dishView(versioned({ conceptVersionCount: 1 })).version).toBeNull();
  });

  it("is null, not undefined, for a dish whose snapshot set no version count", () => {
    const dish = versioned();
    delete (dish as { conceptVersionCount?: number }).conceptVersionCount;
    expect(dishView(dish).version).toBeNull();
  });

  it("keeps a null note null: the card shows the label alone, never an empty note", () => {
    expect(dishView(versioned({ versionNote: null })).version).toEqual({ label: "With egg", note: null });
  });

  it("is null when neither a label nor a note is known", () => {
    expect(dishView(versioned({ variantLabel: null, versionNote: null })).version).toBeNull();
  });
});

describe("version rows keep the dietary floor (CLAUDE.md hard rule, AC-07)", () => {
  it("a version that breaks a rule, or is unknown for it, is not eligible however good its note", () => {
    const rules = makeRules(["pork_free"]);
    const pork = versioned({ dishId: "SYN-010/pork", variantLabel: "With pork", dietary: { pork_free: "not_compatible" } });
    const unknown = versioned({ dishId: "SYN-010/mystery", variantLabel: "House style", dietary: { pork_free: "unknown" } });
    const plain = versioned({ dishId: "SYN-010/ref", variantLabel: "Plain", dietary: { pork_free: "compatible" } });
    expect(eligible(pork, rules).ok).toBe(false);
    expect(eligible(unknown, rules).ok).toBe(false);
    expect(eligible(plain, rules).ok).toBe(true);
  });
});
