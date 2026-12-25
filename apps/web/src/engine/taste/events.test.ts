// Issue #242: event rules AC-12-04 to AC-12-08, the ceiling lift AC-12-22, and replay / undo (rule 4: every signal
// can be undone). AC-12-07 and AC-12-22 follow the owner decisions of 2026-12-24. The entry point is `applyAnswer`
// (feature 12, "Data dependencies"); it takes every event kind, not only answers.
// Spec: docs/features/12-taste-model.md. Each answer and chip changes exactly the documented fields.
// Synthetic fixture only (tests/taste/fixtures.ts); twin similarities are worked out in .agent-handoff/242/tests.md.
import { describe, expect, it } from "vitest";

import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import {
  A1,
  A2,
  A3,
  CORIANDER_REQUIRED,
  HOT,
  JP_NOODLE,
  MAPO_HOME,
  MAPO_SICHUAN,
  N1,
  WARM,
  X1,
  X4,
  catalogOf,
  deepFreeze,
  variant,
} from "../../../tests/taste/fixtures";
import {
  DIM_CHIPS,
  adjustedPEaten,
  applyAnswer,
  createProfile,
  filterCandidate,
  pEatenAdjustment,
  replay,
  undo,
  type TasteEvent,
  type TasteProfile,
} from "./index";

const catalog = catalogOf();
const fresh = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const TASTE_FIELDS = [
  "anchors",
  "answers",
  "ceilings",
  "avoid_ingredients",
  "downranked",
  "excluded",
  "version_choice",
] as const;

/** Top-level profile fields whose JSON differs between two states. */
function changed(before: TasteProfile, after: TasteProfile): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter(
      (k) =>
        JSON.stringify((before as unknown as Record<string, unknown>)[k]) !==
        JSON.stringify((after as unknown as Record<string, unknown>)[k]),
    )
    .sort();
}

/** The ceiling on `dim` ({ value, set_by }), or null when none is set ("value or none", AC-12-01). */
function ceiling(p: TasteProfile, dim: string): { value: number; set_by: string } | null {
  const c = (p.ceilings as unknown as Record<string, { value: number | null; set_by: string | null } | null | undefined>)[dim];
  return c && c.value !== null && c.value !== undefined ? { value: c.value, set_by: c.set_by as string } : null;
}

const tasteOnly = (p: TasteProfile) => Object.fromEntries(TASTE_FIELDS.map((f) => [f, p[f]]));
const answer = (
  d: { version_id: string },
  a: "crave" | "would_order" | "wouldnt_order" | "no_impression",
  chips?: Extract<TasteEvent, { kind: "answer" }>["chips"],
): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer: a, ...(chips ? { chips } : {}) });

describe("answers (AC-12-04)", () => {
  it("Crave adds an anchor with W_CRAVE and answers[d] = V_CRAVE", () => {
    const before = fresh();
    const after = applyAnswer(before, answer(A1, "crave"), catalog);
    expect(after.anchors).toEqual([{ version_id: A1.version_id, weight: K.W_CRAVE }]);
    expect(after.answers).toEqual({ [A1.version_id]: K.V_CRAVE });
    expect(changed(before, after)).toEqual(["anchors", "answers", "p_eaten_adj"]);
  });

  it("an onboarding favourite counts as Crave", () => {
    const viaFav = applyAnswer(fresh(), { kind: "favourite", version_id: A2.version_id }, catalog);
    const viaCrave = applyAnswer(fresh(), answer(A2, "crave"), catalog);
    expect(tasteOnly(viaFav)).toEqual(tasteOnly(viaCrave));
    expect(viaFav.anchors).toEqual([{ version_id: A2.version_id, weight: K.W_CRAVE }]);
  });

  it("Would order adds an anchor with W_LIKE and answers[d] = V_LIKE", () => {
    const before = fresh();
    const after = applyAnswer(before, answer(A3, "would_order"), catalog);
    expect(after.anchors).toEqual([{ version_id: A3.version_id, weight: K.W_LIKE }]);
    expect(after.answers).toEqual({ [A3.version_id]: K.V_LIKE });
    expect(changed(before, after)).toEqual(["anchors", "answers", "p_eaten_adj"]);
  });

  it("Wouldn't order sets answers[d] = V_NO and adds d to downranked; no anchor, nothing excluded", () => {
    const before = fresh();
    const after = applyAnswer(before, answer(N1, "wouldnt_order"), catalog);
    expect(after.answers).toEqual({ [N1.version_id]: K.V_NO });
    expect(after.downranked).toEqual([N1.version_id]);
    expect(after.anchors).toEqual([]);
    expect(after.excluded).toEqual([]);
    expect(changed(before, after)).toEqual(["answers", "downranked", "p_eaten_adj"]);
  });

  it("does not mutate the profile it is given", () => {
    const before = deepFreeze(applyAnswer(fresh(), answer(A1, "crave"), catalog));
    const snapshot = JSON.stringify(before);
    applyAnswer(before, answer(N1, "wouldnt_order", [{ kind: "too_much", dim: "umami" }]), catalog);
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});

describe("reason chips on Wouldn't order (AC-12-05)", () => {
  /** A2 (chili_heat 0.5, sweet 0.6) is a Crave anchor in every case below. */
  const withAnchor = () => applyAnswer(fresh(), answer(A2, "crave"), catalog);

  it("maps Too spicy to chili_heat and Too sweet to sweet", () => {
    expect(DIM_CHIPS.too_spicy).toBe("chili_heat");
    expect(DIM_CHIPS.too_sweet).toBe("sweet");
  });

  it("a dim chip sets ceilings[k] = d[k] - CEIL_MARGIN, with the dish that set it, and changes nothing else", () => {
    const start = withAnchor();
    const plain = applyAnswer(start, answer(HOT, "wouldnt_order"), catalog);
    const chip = applyAnswer(start, answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: DIM_CHIPS.too_spicy }]), catalog);
    // HOT chili_heat 0.7 - CEIL_MARGIN 0.05 = 0.65; anchor A2 has 0.5 < 0.7, so the ceiling is set.
    expect(ceiling(chip, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(chip, "chili_heat")?.set_by).toBe(HOT.version_id);
    expect(changed(plain, chip)).toEqual(["ceilings"]);
  });

  it("does not set the ceiling when an anchor sits at or above the dish on that dim", () => {
    const start = withAnchor();
    // WARM chili_heat 0.45 <= A2's 0.5: no ceiling.
    const below = applyAnswer(start, answer(WARM, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(ceiling(below, "chili_heat")).toBeNull();
    // Equal (a[k] >= d[k]) also keeps the ceiling off.
    const equalDish = variant(HOT, "hot/equal", { chili_heat: 0.5 });
    const cat = catalogOf([...catalog.values(), equalDish]);
    const equal = applyAnswer(start, answer(equalDish, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), cat);
    expect(ceiling(equal, "chili_heat")).toBeNull();
  });

  it("Too sweet uses the same rule on sweet (anchor A2 sweet 0.6 sits above HOT's 0.5)", () => {
    const p = applyAnswer(withAnchor(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "sweet" }]), catalog);
    expect(ceiling(p, "sweet")).toBeNull();
    const noAnchor = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "sweet" }]), catalog);
    expect(ceiling(noAnchor, "sweet")?.value).toBeCloseTo(0.45, 12); // 0.50 - 0.05
  });

  it("a salty chip records a learned salty ceiling set by the dish (how wide it blocks: filter.test.ts, AC-12-14)", () => {
    const plain = applyAnswer(fresh(), answer(HOT, "wouldnt_order"), catalog);
    const p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }]), catalog);
    expect(ceiling(p, "salty")).not.toBeNull();
    expect(ceiling(p, "salty")?.set_by).toBe(HOT.version_id);
    expect(changed(plain, p)).toEqual(["ceilings"]);
  });

  it("serving_temp has no role, so no chip sets a ceiling on it (AC-11-23)", () => {
    let p: TasteProfile | null = null;
    try {
      p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "serving_temp" }]), catalog);
    } catch {
      p = null; // refusing the chip is also fine
    }
    if (p) expect(ceiling(p, "serving_temp")).toBeNull();
  });

  it("bitter gets a learned ceiling like other dims (AC-12-15)", () => {
    const p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }]), catalog);
    expect(ceiling(p, "bitter")?.value).toBeCloseTo(0.35, 12); // HOT bitter 0.40 - 0.05
    expect(ceiling(p, "bitter")?.set_by).toBe(HOT.version_id);
  });

  it("a chip only lowers a ceiling (AC-12-05 example): 0.55, Too spicy on 0.80 leaves 0.55 and its dish; on 0.50 lowers to 0.45", () => {
    const at060 = variant(A1, "chip/chili060", { chili_heat: 0.6 });
    const at080 = variant(A1, "chip/chili080", { chili_heat: 0.8 });
    const at050 = variant(A1, "chip/chili050", { chili_heat: 0.5 });
    const cat = catalogOf([...catalog.values(), at060, at080, at050]);
    const spicy = (d: { version_id: string }) => answer(d, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]);
    const p055 = applyAnswer(fresh(), spicy(at060), cat);
    expect(ceiling(p055, "chili_heat")?.value).toBeCloseTo(0.55, 12);
    const higher = applyAnswer(p055, spicy(at080), cat);
    expect(ceiling(higher, "chili_heat")?.value).toBeCloseTo(0.55, 12);
    expect(ceiling(higher, "chili_heat")?.set_by).toBe(at060.version_id);
    const lower = applyAnswer(p055, spicy(at050), cat);
    expect(ceiling(lower, "chili_heat")?.value).toBeCloseTo(0.45, 12);
    expect(ceiling(lower, "chili_heat")?.set_by).toBe(at050.version_id);
    // the same through replay
    expect(ceiling(replay(fresh(), [spicy(at060), spicy(at080)], cat), "chili_heat")?.set_by).toBe(at060.version_id);
  });

  it("a later Crave does not silently drop a ceiling set earlier by another dish", () => {
    const p = replay(
      fresh(),
      [answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), answer(A1, "crave")],
      catalog,
    );
    expect(ceiling(p, "chili_heat")?.set_by).toBe(HOT.version_id);
  });

  it("Has something I don't eat adds the ingredient to avoid_ingredients and changes nothing else", () => {
    const plain = applyAnswer(fresh(), answer(CORIANDER_REQUIRED, "wouldnt_order"), catalog);
    const chip = applyAnswer(
      fresh(),
      answer(CORIANDER_REQUIRED, "wouldnt_order", [{ kind: "avoid_ingredient", ingredient: "coriander" }]),
      catalog,
    );
    expect(chip.avoid_ingredients).toEqual(["coriander"]);
    expect(changed(plain, chip)).toEqual(["avoid_ingredients"]);
  });

  it("Don't show again adds the dish to excluded; it and every twin with sim >= TWIN_SIM are filtered out", () => {
    const plain = applyAnswer(fresh(), answer(N1, "wouldnt_order"), catalog);
    const p = applyAnswer(fresh(), answer(N1, "wouldnt_order", [{ kind: "dont_show_again" }]), catalog);
    expect(p.excluded).toEqual([N1.version_id]);
    expect(changed(plain, p)).toEqual(["excluded"]);
    const ctx = { catalog, isEligible: () => true };
    // X4 is N1's twin: sim(X4, N1) = 7544/8400 = 0.898095... >= TWIN_SIM 0.8 (#268 tests.md; was 8048/8400 before the aroma set).
    expect(filterCandidate(X4, p, ctx)).toEqual({ keep: false, reason: "excluded" });
    expect(filterCandidate(N1, p, ctx).keep).toBe(false);
    // X1 is not: sim(X1, N1) = 3552/8400 = 0.422857...
    expect(filterCandidate(X1, p, ctx)).toEqual({ keep: true });
  });

  it("only Don't show again excludes: other chips leave excluded empty", () => {
    const p = applyAnswer(
      fresh(),
      answer(HOT, "wouldnt_order", [
        { kind: "too_much", dim: "chili_heat" },
        { kind: "avoid_ingredient", ingredient: "coriander" },
      ]),
      catalog,
    );
    expect(p.excluded).toEqual([]);
  });

  it("Not the version I know undoes the answer, records the other version and leaves the taste fields as before", () => {
    const start = applyAnswer(fresh(), answer(A1, "crave"), catalog);
    const p = applyAnswer(
      start,
      answer(MAPO_SICHUAN, "wouldnt_order", [{ kind: "not_my_version", other_version_id: MAPO_HOME.version_id }]),
      catalog,
    );
    expect(p.version_choice).toEqual({ mapo: MAPO_HOME.version_id });
    expect(p.answers[MAPO_SICHUAN.version_id]).toBeUndefined();
    expect(p.downranked).not.toContain(MAPO_SICHUAN.version_id);
    expect({ ...tasteOnly(p), version_choice: null }).toEqual({ ...tasteOnly(start), version_choice: null });
  });

  it("Not the version I know rejects an other version of a different concept", () => {
    expect(() =>
      applyAnswer(
        fresh(),
        answer(MAPO_SICHUAN, "wouldnt_order", [{ kind: "not_my_version", other_version_id: A1.version_id }]),
        catalog,
      ),
    ).toThrow();
  });
});

describe("a loved dish above a ceiling lifts it, never removes it (AC-12-22, owner decision 2026-12-24)", () => {
  // Start: Too spicy on HOT (chili 0.70), no anchor -> chili ceiling 0.70 - 0.05 = 0.65, set by HOT.
  // Probes are copies of A1 (CN / braise, chili 0.20, salty 0.50, bitter 0) with one value changed.
  const CHILI_080 = variant(A1, "lift/chili080", { chili_heat: 0.8 });
  const CHILI_060 = variant(A1, "lift/chili060", { chili_heat: 0.6 });
  const CHILI_085 = variant(A1, "lift/chili085", { chili_heat: 0.85 });
  const CHILI_080_COPY = variant(A1, "lift/chili080-copy", { chili_heat: 0.8 });
  const SALTY_085 = variant(A1, "lift/salty085", { salty: 0.85 });
  const BOTH = variant(A1, "lift/both", { chili_heat: 0.8, bitter: 0.5 });
  const cat = catalogOf([...catalog.values(), CHILI_080, CHILI_060, CHILI_085, CHILI_080_COPY, SALTY_085, BOTH]);
  const tooSpicy = answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]);
  const start = () => applyAnswer(fresh(), tooSpicy, cat);
  const ctx = { catalog: cat, isEligible: () => true };

  it("the starting ceiling is 0.65, set by HOT", () => {
    expect(ceiling(start(), "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(start(), "chili_heat")?.set_by).toBe(HOT.version_id);
  });

  it("owner test: a Crave on a dish above the ceiling raises it to that dish's value and records the dish", () => {
    const p = applyAnswer(start(), answer(CHILI_080, "crave"), cat);
    expect(ceiling(p, "chili_heat")?.value).toBeCloseTo(0.8, 12);
    expect(ceiling(p, "chili_heat")?.set_by).toBe(CHILI_080.version_id);
  });

  it("owner test: a Would order on a dish above the ceiling raises it the same way", () => {
    const p = applyAnswer(start(), answer(CHILI_080, "would_order"), cat);
    expect(ceiling(p, "chili_heat")?.value).toBeCloseTo(0.8, 12);
    expect(ceiling(p, "chili_heat")?.set_by).toBe(CHILI_080.version_id);
  });

  it("an onboarding favourite counts as Crave and lifts it too", () => {
    const p = applyAnswer(start(), { kind: "favourite", version_id: CHILI_080.version_id }, cat);
    expect(ceiling(p, "chili_heat")?.value).toBeCloseTo(0.8, 12);
    expect(ceiling(p, "chili_heat")?.set_by).toBe(CHILI_080.version_id);
  });

  it("owner test: No impression on a dish above the ceiling leaves every ceiling unchanged", () => {
    const before = applyAnswer(start(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }]), cat);
    const after = applyAnswer(before, answer(CHILI_080, "no_impression"), cat);
    expect(after.ceilings).toEqual(before.ceilings);
    expect(ceiling(after, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(after, "chili_heat")?.set_by).toBe(HOT.version_id);
    const salty = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }]), cat);
    expect(applyAnswer(salty, answer(SALTY_085, "no_impression"), cat).ceilings).toEqual(salty.ceilings);
  });

  it("a Wouldn't order (no chip) on a dish above the ceiling leaves it at 0.65", () => {
    const p = applyAnswer(start(), answer(CHILI_080, "wouldnt_order"), cat);
    expect(ceiling(p, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(p, "chili_heat")?.set_by).toBe(HOT.version_id);
  });

  it("a Crave on a dish below the ceiling, or exactly at it, changes nothing", () => {
    const below = applyAnswer(start(), answer(CHILI_060, "crave"), cat);
    expect(ceiling(below, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(below, "chili_heat")?.set_by).toBe(HOT.version_id);
    // "Exactly at" uses the stored value itself (0.7 - 0.05 is 0.6499999999999999 in floating point): d[k] > ceiling fails.
    const stored = ceiling(start(), "chili_heat")?.value as number;
    const atCeiling = variant(A1, "lift/at-ceiling", { chili_heat: stored });
    const cat2 = catalogOf([...cat.values(), atCeiling]);
    const at = applyAnswer(applyAnswer(fresh(), tooSpicy, cat2), answer(atCeiling, "crave"), cat2);
    expect(ceiling(at, "chili_heat")).toEqual({ value: stored, set_by: HOT.version_id });
  });

  it("is never removed: after the lift the ceiling still drops a hotter dish and keeps one at the new value", () => {
    const p = applyAnswer(start(), answer(CHILI_080, "crave"), cat);
    expect(ceiling(p, "chili_heat")).not.toBeNull();
    expect(filterCandidate(CHILI_085, p, ctx)).toEqual({ keep: false, reason: "ceiling" });
    expect(filterCandidate(CHILI_080_COPY, p, ctx)).toEqual({ keep: true });
  });

  it("lifts only the dims where the dish is above the ceiling; a dish above two ceilings lifts both", () => {
    const two = applyAnswer(start(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }]), cat);
    // two: chili 0.65 (HOT), bitter 0.40 - 0.05 = 0.35 (HOT)
    const onlyChili = applyAnswer(two, answer(CHILI_080, "crave"), cat); // bitter 0 <= 0.35
    expect(ceiling(onlyChili, "bitter")?.value).toBeCloseTo(0.35, 12);
    expect(ceiling(onlyChili, "bitter")?.set_by).toBe(HOT.version_id);
    const both = applyAnswer(two, answer(BOTH, "would_order"), cat);
    expect(ceiling(both, "chili_heat")).toEqual({ value: 0.8, set_by: BOTH.version_id });
    expect(ceiling(both, "bitter")).toEqual({ value: 0.5, set_by: BOTH.version_id });
  });

  it("undoing the lifting Crave puts the ceiling back to 0.65 set by HOT (replay, rule 4)", () => {
    const events = [tooSpicy, answer(CHILI_080, "crave")];
    const back = undo(fresh(), events, 1, cat);
    expect(back).toEqual(start());
    expect(ceiling(back, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(back, "chili_heat")?.set_by).toBe(HOT.version_id);
  });

  it.each(["crave", "would_order"] as const)(
    "a list move to %s on a dish above the ceiling lifts it, the same as the direct answer (AC-12-08)",
    (to) => {
      const moved = replay(
        fresh(),
        [tooSpicy, answer(CHILI_080, "wouldnt_order"), { kind: "list_move", version_id: CHILI_080.version_id, to }],
        cat,
      );
      const direct = replay(fresh(), [tooSpicy, answer(CHILI_080, to)], cat);
      expect(ceiling(moved, "chili_heat")?.value).toBeCloseTo(0.8, 12);
      expect(ceiling(moved, "chili_heat")?.set_by).toBe(CHILI_080.version_id);
      expect(tasteOnly(moved)).toEqual(tasteOnly(direct));
    },
  );

  it("moving the lifting dish to Wouldn't order takes the lift back, as if the Crave was never given (AC-12-08, AC-12-22)", () => {
    const moved = replay(
      fresh(),
      [tooSpicy, answer(CHILI_080, "crave"), { kind: "list_move", version_id: CHILI_080.version_id, to: "wouldnt_order" }],
      cat,
    );
    expect(ceiling(moved, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(moved, "chili_heat")?.set_by).toBe(HOT.version_id);
    expect(tasteOnly(moved)).toEqual(tasteOnly(replay(fresh(), [tooSpicy, answer(CHILI_080, "wouldnt_order")], cat)));
  });

  it("moving the lifting dish to the No impression pile takes the lift back and leaves no answer (AC-03-33, AC-12-22)", () => {
    // A recap move to No impression (03 has four piles). The event type must allow `to: "no_impression"`.
    const moved = replay(
      fresh(),
      [tooSpicy, answer(CHILI_080, "crave"), { kind: "list_move", version_id: CHILI_080.version_id, to: "no_impression" }],
      cat,
    );
    expect(ceiling(moved, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(moved, "chili_heat")?.set_by).toBe(HOT.version_id);
    expect(moved.answers[CHILI_080.version_id]).toBeUndefined();
    expect(tasteOnly(moved)).toEqual(tasteOnly(start()));
  });

  it("the move through replay equals stepping applyAnswer for a lift taken back", () => {
    const events: TasteEvent[] = [
      tooSpicy,
      answer(CHILI_080, "crave"),
      { kind: "list_move", version_id: CHILI_080.version_id, to: "wouldnt_order" },
    ];
    const stepwise = events.reduce((p, e) => applyAnswer(p, e, cat), fresh());
    expect(tasteOnly(stepwise)).toEqual(tasteOnly(replay(fresh(), events, cat)));
  });

  it.each(["crave", "would_order"] as const)(
    "salty too: chip on HOT (0.80) sets 0.75; a %s on a dish at 0.85 raises ceilings.salty to 0.85",
    (a) => {
      const s = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }]), cat);
      expect(ceiling(s, "salty")?.value).toBeCloseTo(0.75, 12);
      const lifted = applyAnswer(s, answer(SALTY_085, a), cat);
      expect(ceiling(lifted, "salty")?.value).toBeCloseTo(0.85, 12);
      expect(ceiling(lifted, "salty")?.set_by).toBe(SALTY_085.version_id);
    },
  );
});

describe("No impression (AC-12-06)", () => {
  it("changes no taste field, only p_eaten_adj", () => {
    const before = replay(fresh(), [answer(A1, "crave"), answer(N1, "wouldnt_order")], catalog);
    const after = applyAnswer(before, answer(X1, "no_impression"), catalog);
    expect(tasteOnly(after)).toEqual(tasteOnly(before));
    expect(changed(before, after)).toEqual(["p_eaten_adj"]);
  });

  it("changes no taste field even when it follows a chip that set a ceiling", () => {
    const before = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    const after = applyAnswer(before, answer(WARM, "no_impression"), catalog);
    expect(tasteOnly(after)).toEqual(tasteOnly(before));
  });

  it("multiplies (country, family) by NOIMP_FAMILY_MULT and other families of that country by NOIMP_COUNTRY_MULT", () => {
    const p = applyAnswer(fresh(), answer(X1, "no_impression"), catalog); // CN / braise
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(0.5, 12);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(0.8, 12);
    expect(pEatenAdjustment(p, "JP", "braise")).toBe(1);
    expect(pEatenAdjustment(p, "JP", "noodle_soup")).toBe(1);
  });

  it("compounds: two No impressions in one family give 0.5 x 0.5 and 0.8 x 0.8", () => {
    const p = replay(fresh(), [answer(X1, "no_impression"), answer(A1, "no_impression")], catalog);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(0.25, 12);
    expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(0.64, 12);
  });

  it("other families of the country take the country multiplier: CN/braise then CN/tofu", () => {
    const p = replay(fresh(), [answer(X1, "no_impression"), answer(N1, "no_impression")], catalog);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(0.4, 12); // 0.5 x 0.8
    expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(0.4, 12); // 0.8 x 0.5
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(0.64, 12); // 0.8 x 0.8
  });

  it("a fresh profile has adjustment 1 everywhere", () => {
    expect(pEatenAdjustment(fresh(), "CN", "braise")).toBe(1);
  });
});

describe("eaten signals (AC-12-07)", () => {
  const eatenEvents: [string, TasteEvent][] = [
    ["Crave", answer(A1, "crave")],
    ["Would order", answer(A1, "would_order")],
    ["Wouldn't order", answer(A1, "wouldnt_order")],
    ["Eat this", { kind: "eat_this", version_id: A1.version_id }],
    ["cooked", { kind: "cooked", version_id: A1.version_id }],
  ];

  // Owner decision 2026-12-24 (sweep follow-up, #243 round 2): Want to eat (saved) and No impression are not eaten
  // signals; Wouldn't order is (the user knows the dish).
  it("Want to eat (saved) is not an eaten signal: p_eaten_adj does not change", () => {
    const p = applyAnswer(fresh(), { kind: "saved", version_id: A1.version_id }, catalog);
    expect(p.p_eaten_adj).toEqual(fresh().p_eaten_adj);
    expect(pEatenAdjustment(p, "CN", "braise")).toBe(1);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBe(1);
  });

  // Owner decision 2026-12-24: the (c, f) cell takes EATEN_FAMILY_MULT only (1.3, not 1.3 x 1.1 = 1.43); every other
  // family of c takes EATEN_COUNTRY_MULT (1.1); other countries stay at 1. Never both multipliers on one cell.
  it.each(eatenEvents)(
    "%s: (country, family) x EATEN_FAMILY_MULT only, other families of the country x EATEN_COUNTRY_MULT, other countries 1",
    (_name, e) => {
      const p = applyAnswer(fresh(), e, catalog); // A1 is CN / braise
      const cell = pEatenAdjustment(p, "CN", "braise");
      expect(cell).toBeCloseTo(K.EATEN_FAMILY_MULT, 12); // 1.3
      expect(Math.abs(cell - K.EATEN_FAMILY_MULT * K.EATEN_COUNTRY_MULT)).toBeGreaterThan(0.1); // not 1.43
      expect(Math.abs(cell - K.EATEN_COUNTRY_MULT)).toBeGreaterThan(0.1); // not 1.1
      expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12); // 1.1
      expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12); // 1.1
      expect(pEatenAdjustment(p, JP_NOODLE.country, JP_NOODLE.family)).toBe(1);
      expect(pEatenAdjustment(p, "JP", "braise")).toBe(1); // same family, other country: unchanged
    },
  );

  it("two eaten signals on (c, f) compound: the cell is 1.3 x 1.3 = 1.69, other families 1.1 x 1.1 = 1.21", () => {
    const p = replay(fresh(), [answer(A1, "crave"), { kind: "eat_this", version_id: X1.version_id }], catalog); // both CN / braise
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.EATEN_FAMILY_MULT * K.EATEN_FAMILY_MULT, 12);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(1.69, 12);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(1.21, 12);
    expect(pEatenAdjustment(p, "JP", "noodle_soup")).toBe(1);
    // the cap still applies to P(eaten): 0.5 x 1.69 = 0.845 stays, 0.6 x 1.69 = 1.014 -> P_CAP
    expect(adjustedPEaten(0.5, p, "CN", "braise")).toBeCloseTo(0.845, 12);
    expect(adjustedPEaten(0.6, p, "CN", "braise")).toBe(K.P_CAP);
  });

  it("eaten signals on two families of one country: each cell is 1.3 x 1.1 = 1.43 (one signal per multiplier, not both at once)", () => {
    // A1 is CN / braise, N1 is CN / tofu. braise: family x1.3 (A1) then country x1.1 (N1); tofu the reverse.
    const p = replay(fresh(), [answer(A1, "crave"), answer(N1, "wouldnt_order")], catalog);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(1.43, 12);
    expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(1.43, 12);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(1.21, 12);
  });

  it.each(["eat_this", "cooked", "saved"] as const)("%s changes no taste field", (kind) => {
    const before = applyAnswer(fresh(), answer(A2, "crave"), catalog);
    const after = applyAnswer(before, { kind, version_id: A1.version_id }, catalog);
    expect(tasteOnly(after)).toEqual(tasteOnly(before));
  });

  it("a favourite is an eaten signal too (it counts as Crave)", () => {
    const p = applyAnswer(fresh(), { kind: "favourite", version_id: A1.version_id }, catalog);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(1.1, 12);
  });

  it("caps P(eaten) at P_CAP after the personal adjustment", () => {
    const p = applyAnswer(fresh(), { kind: "eat_this", version_id: A1.version_id }, catalog); // CN / braise
    expect(adjustedPEaten(0.5, p, "CN", "stirfry")).toBeCloseTo(0.55, 12); // 0.5 x 1.1, under the cap
    expect(adjustedPEaten(0.8, p, "CN", "stirfry")).toBeCloseTo(0.88, 12); // 0.8 x 1.1 = 0.88 < 0.95
    expect(adjustedPEaten(0.9, p, "CN", "stirfry")).toBe(K.P_CAP); // 0.9 x 1.1 = 0.99 -> 0.95
    expect(adjustedPEaten(0.5, p, "CN", "braise")).toBeCloseTo(0.65, 12); // 0.5 x 1.3 (not 0.715 = 0.5 x 1.43)
    expect(adjustedPEaten(0.8, p, "CN", "braise")).toBe(K.P_CAP); // 0.8 x 1.3 = 1.04 -> 0.95
    expect(adjustedPEaten(0.99, fresh(), "JP", "noodle_soup")).toBe(K.P_CAP); // adjustment 1, still capped
    expect(adjustedPEaten(0.3, fresh(), "JP", "noodle_soup")).toBeCloseTo(0.3, 12);
  });
});

describe("list moves replace the answer (AC-12-08)", () => {
  const moves: [string, "crave" | "would_order" | "wouldnt_order", "crave" | "would_order" | "wouldnt_order"][] = [
    ["Crave -> Wouldn't order", "crave", "wouldnt_order"],
    ["Crave -> Would order", "crave", "would_order"],
    ["Would order -> Crave", "would_order", "crave"],
    ["Wouldn't order -> Crave", "wouldnt_order", "crave"],
    ["Wouldn't order -> Would order", "wouldnt_order", "would_order"],
  ];

  it.each(moves)("%s leaves the taste fields as if the new answer had been given", (_n, from, to) => {
    const start = applyAnswer(fresh(), answer(A2, "crave"), catalog);
    const moved = replay(start, [answer(A1, from), { kind: "list_move", version_id: A1.version_id, to }], catalog);
    const direct = applyAnswer(start, answer(A1, to), catalog);
    expect(tasteOnly(moved)).toEqual(tasteOnly(direct));
  });

  it("a move takes back the old answer's Has something I don't eat chip: the profile is rebuilt by replay (AC-12-08)", () => {
    // AC-12-08 (rewritten 2026-12-24) requires the replayed profile; the applyAnswer-only path is not specified
    // (review round 1 finding 2), so only replay is asserted here.
    const avoid = answer(CORIANDER_REQUIRED, "wouldnt_order", [{ kind: "avoid_ingredient", ingredient: "coriander" }]);
    const moved = replay(fresh(), [avoid, { kind: "list_move", version_id: CORIANDER_REQUIRED.version_id, to: "crave" }], catalog);
    expect(moved.avoid_ingredients).toEqual([]);
    expect(tasteOnly(moved)).toEqual(tasteOnly(replay(fresh(), [answer(CORIANDER_REQUIRED, "crave")], catalog)));
  });

  // #243 review round 1 finding 6. AC-12-08: a move replaces the old answer and nothing the old answer caused
  // survives, so the No impression cut (x0.5 on CN/braise, x0.8 on other CN families) goes; AC-12-07: the new answer
  // is a Crave / Would order, an eaten signal, so (CN, braise) x1.3 and other CN families x1.1. Expected: exactly the
  // profile of a direct answer: braise 1.3 (not 0.5, not 0.5 x 1.3 = 0.65), stirfry 1.1 (not 0.8 or 0.88).
  it.each(["crave", "would_order"] as const)(
    "No impression -> %s by a move gives the full eaten boost: (CN, braise) 1.3, other CN families 1.1",
    (to) => {
      const moved = replay(
        fresh(),
        [answer(A1, "no_impression"), { kind: "list_move", version_id: A1.version_id, to }],
        catalog,
      );
      expect(pEatenAdjustment(moved, "CN", "braise")).toBeCloseTo(1.3, 12);
      expect(pEatenAdjustment(moved, "CN", "stirfry")).toBeCloseTo(1.1, 12);
      expect(moved.p_eaten_adj).toEqual(replay(fresh(), [answer(A1, to)], catalog).p_eaten_adj);
    },
  );

  // #243 review round 2 finding 3. AC-12-08: a pile move replaces the answer before it, and the result equals the
  // profile of a user who never gave the old answer. Crave -> No impression pile -> Crave ends as a plain Crave:
  // (CN, braise) 1 x 1.3 = 1.3, other CN families 1 x 1.1 = 1.1. Not 1.3 x 0.5 = 0.65 (the replaced pile move's cut
  // kept) and not 1.1 x 0.8 = 0.88.
  it("Crave -> move to No impression -> move back to Crave ends at the full eaten adjustment: (CN, braise) 1.3, other CN 1.1", () => {
    const moved = replay(
      fresh(),
      [
        answer(A1, "crave"),
        { kind: "list_move", version_id: A1.version_id, to: "no_impression" },
        { kind: "list_move", version_id: A1.version_id, to: "crave" },
      ],
      catalog,
    );
    expect(pEatenAdjustment(moved, "CN", "braise")).toBeCloseTo(K.EATEN_FAMILY_MULT, 12);
    expect(pEatenAdjustment(moved, "CN", "stirfry")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12);
    expect(moved).toEqual(replay(fresh(), [answer(A1, "crave")], catalog));
  });

  // #243 review round 2 finding 4 (judgement b). AC-12-07: Wouldn't order is an eaten signal (the user knows the
  // dish); AC-12-08: a move replaces the No impression answer under the same rules. So braise 1 x 1.3 = 1.3,
  // stirfry 1 x 1.1 = 1.1, equal to a direct Wouldn't order (not 0.5, not 0.65).
  it("No impression -> move to Wouldn't order counts as eaten: (CN, braise) 1.3, other CN 1.1, as a direct Wouldn't order", () => {
    const moved = replay(
      fresh(),
      [answer(A1, "no_impression"), { kind: "list_move", version_id: A1.version_id, to: "wouldnt_order" }],
      catalog,
    );
    expect(pEatenAdjustment(moved, "CN", "braise")).toBeCloseTo(K.EATEN_FAMILY_MULT, 12);
    expect(pEatenAdjustment(moved, "CN", "stirfry")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12);
    expect(moved).toEqual(replay(fresh(), [answer(A1, "wouldnt_order")], catalog));
  });

  // #243 review round 2 finding 4. Two moves after No impression count the eaten signal once: 1.3, not 1.3 x 1.3 = 1.69.
  it("No impression -> Crave -> Would order by moves: the eaten signal counts once, (CN, braise) 1.3", () => {
    const moved = replay(
      fresh(),
      [
        answer(A1, "no_impression"),
        { kind: "list_move", version_id: A1.version_id, to: "crave" },
        { kind: "list_move", version_id: A1.version_id, to: "would_order" },
      ],
      catalog,
    );
    expect(pEatenAdjustment(moved, "CN", "braise")).toBeCloseTo(K.EATEN_FAMILY_MULT, 12);
    expect(moved).toEqual(replay(fresh(), [answer(A1, "would_order")], catalog));
  });

  // #243 review round 2 findings 3 and 4, PRD rule 4: undoing a move gives back the state before it.
  it("No impression -> Crave, then undo of the move: back to the No impression cut, (CN, braise) 0.5, other CN 0.8", () => {
    const events: TasteEvent[] = [answer(A1, "no_impression"), { kind: "list_move", version_id: A1.version_id, to: "crave" }];
    const p = undo(fresh(), events, 1, catalog);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.NOIMP_FAMILY_MULT, 12);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(K.NOIMP_COUNTRY_MULT, 12);
    expect(p).toEqual(replay(fresh(), [answer(A1, "no_impression")], catalog));
  });

  it("Crave -> No impression pile -> Crave, then undo of the last move: the No impression pile state (no Crave anchor)", () => {
    const toPile: TasteEvent = { kind: "list_move", version_id: A1.version_id, to: "no_impression" };
    const events: TasteEvent[] = [answer(A1, "crave"), toPile, { kind: "list_move", version_id: A1.version_id, to: "crave" }];
    const p = undo(fresh(), events, 2, catalog);
    expect(p.anchors).toEqual([]);
    expect(p).toEqual(replay(fresh(), [answer(A1, "crave"), toPile], catalog));
  });

  // Coordinator default, owner default pending 2026-12-24 (review round 2 note: the spec does not say whether a
  // re-ask answer replaces an old No impression). Default: a No impression dish that comes back on a re-ask
  // (AC-03-32) and is answered directly with Crave or Would order is replaced by that answer, the same as a move
  // (AC-12-08), so the cut goes and the eaten signal counts in full: (CN, braise) 1 x 1.3 = 1.3, other CN 1.1, not
  // 0.5 x 1.3 = 0.65 and not 0.8 x 1.1 = 0.88. If the owner decides otherwise, flip this one test.
  it.each(["crave", "would_order"] as const)(
    "owner default pending 2026-12-24: a re-ask answer %s replaces the earlier No impression: (CN, braise) 1.3, other CN 1.1",
    (a) => {
      const p = replay(fresh(), [answer(A1, "no_impression"), answer(A1, a)], catalog);
      expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.EATEN_FAMILY_MULT, 12);
      expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12);
      expect(p).toEqual(replay(fresh(), [answer(A1, a)], catalog));
    },
  );

  // AC-12-08 (re-ask sentence added 2026-12-24 in 1358eda, coordinator default seen by the owner): a re-ask Crave,
  // Would order or Wouldn't order replaces the No impression answer, the same as a pile move. Wouldn't order is an
  // eaten signal (AC-12-07): (CN, braise) 1 x 1.3 = 1.3, other CN 1 x 1.1 = 1.1; not 0.5 x 1.3 = 0.65, not
  // 0.8 x 1.1 = 0.88. With a Too spicy chip the result still equals the direct answer with that chip.
  it.each([
    ["no chip", undefined],
    ["Too spicy chip", [{ kind: "too_much", dim: "chili_heat" }] as const],
  ] as const)("a re-ask Wouldn't order (%s) replaces the earlier No impression: (CN, braise) 1.3, other CN 1.1", (_n, chips) => {
    const reask = answer(A1, "wouldnt_order", chips ? [...chips] : undefined);
    const p = replay(fresh(), [answer(A1, "no_impression"), reask], catalog);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.EATEN_FAMILY_MULT, 12);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12);
    expect(p).toEqual(replay(fresh(), [reask], catalog));
  });

  // AC-12-08: a "Not the version I know" answer on a re-ask does not replace the No impression. AC-12-05: that answer
  // is undone and only version_choice changes. So (CN, tofu) keeps the No impression cut 1 x 0.5 = 0.5, other CN
  // families 1 x 0.8 = 0.8, no anchor, no answers entry, and version_choice[mapo] = mapo/home.
  it("a re-ask answered Not the version I know does not replace the No impression: (CN, tofu) 0.5, other CN 0.8, version_choice set", () => {
    const ni = answer(MAPO_SICHUAN, "no_impression");
    const notMine = answer(MAPO_SICHUAN, "wouldnt_order", [{ kind: "not_my_version", other_version_id: MAPO_HOME.version_id }]);
    const p = replay(fresh(), [ni, notMine], catalog);
    expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(K.NOIMP_FAMILY_MULT, 12);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.NOIMP_COUNTRY_MULT, 12);
    expect(p.anchors).toEqual([]);
    expect(p.answers).toEqual({});
    const onlyNi = replay(fresh(), [ni], catalog);
    expect(p).toEqual({ ...onlyNi, version_choice: { ...onlyNi.version_choice, [MAPO_SICHUAN.concept_id]: MAPO_HOME.version_id } });
  });

  // Coordinator default applied in c80a343 (owner answer 6; AC-12-25 "answered = any version of the concept",
  // AC-12-08): the re-ask rule works per concept. A later Crave, Would order or Wouldn't order on ANOTHER version of
  // the concept replaces that concept's earlier No impression, the same as a re-ask on the same version: (CN, tofu)
  // 1 x 1.3 = 1.3, other CN families 1 x 1.1 = 1.1; not 0.5 x 1.3 = 0.65, not 0.8 x 1.1 = 0.88. Guard test.
  it.each(["crave", "would_order", "wouldnt_order"] as const)(
    "an answer %s on another version of the concept replaces its earlier No impression: (CN, tofu) 1.3, other CN 1.1",
    (a) => {
      const later = answer(MAPO_HOME, a);
      const p = replay(fresh(), [answer(MAPO_SICHUAN, "no_impression"), later], catalog);
      expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(K.EATEN_FAMILY_MULT, 12);
      expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.EATEN_COUNTRY_MULT, 12);
      expect(p).toEqual(replay(fresh(), [later], catalog));
    },
  );

  // Same default: "Not the version I know" on another version is not an answer (AC-12-05: it is undone and only
  // version_choice changes), so the No impression stays: (CN, tofu) 0.5, other CN 0.8, version_choice set.
  it("Not the version I know on another version of the concept does not replace its No impression: (CN, tofu) 0.5, other CN 0.8", () => {
    const ni = answer(MAPO_SICHUAN, "no_impression");
    const notMine = answer(MAPO_HOME, "wouldnt_order", [{ kind: "not_my_version", other_version_id: MAPO_SICHUAN.version_id }]);
    const p = replay(fresh(), [ni, notMine], catalog);
    expect(pEatenAdjustment(p, "CN", "tofu")).toBeCloseTo(K.NOIMP_FAMILY_MULT, 12);
    expect(pEatenAdjustment(p, "CN", "braise")).toBeCloseTo(K.NOIMP_COUNTRY_MULT, 12);
    expect(p.anchors).toEqual([]);
    expect(p.answers).toEqual({});
    const onlyNi = replay(fresh(), [ni], catalog);
    expect(p).toEqual({ ...onlyNi, version_choice: { ...onlyNi.version_choice, [MAPO_SICHUAN.concept_id]: MAPO_SICHUAN.version_id } });
  });

  it("keeps one anchor per dish after a move (no duplicate)", () => {
    const p = replay(
      fresh(),
      [answer(A1, "would_order"), { kind: "list_move", version_id: A1.version_id, to: "crave" }],
      catalog,
    );
    expect(p.anchors).toEqual([{ version_id: A1.version_id, weight: K.W_CRAVE }]);
  });
});

describe("replay and undo (PRD rule 4)", () => {
  const prior: TasteEvent[] = [
    { kind: "favourite", version_id: A2.version_id },
    answer(A3, "would_order"),
    answer(X1, "no_impression"),
  ];
  const each: [string, TasteEvent][] = [
    ["favourite", { kind: "favourite", version_id: A1.version_id }],
    ["Crave", answer(A1, "crave")],
    ["Would order", answer(A1, "would_order")],
    ["Wouldn't order", answer(N1, "wouldnt_order")],
    ["No impression", answer(N1, "no_impression")],
    ["salty chip", answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }])],
    ["bitter chip", answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }])],
    ["dim chip", answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }])],
    ["avoid chip", answer(CORIANDER_REQUIRED, "wouldnt_order", [{ kind: "avoid_ingredient", ingredient: "coriander" }])],
    ["Don't show again", answer(N1, "wouldnt_order", [{ kind: "dont_show_again" }])],
    [
      "Not the version I know",
      answer(MAPO_SICHUAN, "wouldnt_order", [{ kind: "not_my_version", other_version_id: MAPO_HOME.version_id }]),
    ],
    ["Eat this", { kind: "eat_this", version_id: A1.version_id }],
    ["cooked", { kind: "cooked", version_id: A1.version_id }],
    // "saved" is not listed: since the owner decision of 2026-12-24 it changes no profile field (AC-12-07), so there is
    // nothing to undo; the saved test in "eaten signals" covers it.
    ["list move",{ kind: "list_move", version_id: A3.version_id, to: "wouldnt_order" }],
  ];

  it("replay folds applyAnswer over the events", () => {
    const stepwise = prior.reduce((p, e) => applyAnswer(p, e, catalog), fresh());
    expect(replay(fresh(), prior, catalog)).toEqual(stepwise);
  });

  it.each(each)("applying then undoing %s restores the previous state", (_n, e) => {
    const before = replay(fresh(), prior, catalog);
    const after = applyAnswer(before, e, catalog);
    expect(after).not.toEqual(before);
    expect(undo(fresh(), [...prior, e], prior.length, catalog)).toEqual(before);
  });

  it("undoing an earlier event equals replaying without it", () => {
    const events = [...prior, answer(A1, "crave"), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }])];
    expect(undo(fresh(), events, 1, catalog)).toEqual(replay(fresh(), events.filter((_, i) => i !== 1), catalog));
  });

  // Review round 1 finding 3, coordinator default pending the owner: replay reads stored data and never throws on it.
  // Direct applyAnswer calls with an unknown version or a misplaced chip may still throw (profile.test.ts, AC-12-02).
  it("replay skips an event whose version is no longer in the catalog; the rest of the profile still builds", () => {
    const gone = "gone/old-version";
    const events: TasteEvent[] = [
      answer(A1, "crave"),
      { kind: "answer", version_id: gone, answer: "crave" },
      { kind: "eat_this", version_id: gone },
      answer(N1, "wouldnt_order"),
    ];
    let p: TasteProfile | null = null;
    expect(() => {
      p = replay(fresh(), events, catalog);
    }).not.toThrow();
    expect(p).toEqual(replay(fresh(), [answer(A1, "crave"), answer(N1, "wouldnt_order")], catalog));
  });

  it("replay ignores a stored chip on an answer other than Wouldn't order; the answer itself still counts", () => {
    const events: TasteEvent[] = [
      answer(A2, "crave", [{ kind: "too_much", dim: "chili_heat" }]),
      answer(A3, "would_order", [{ kind: "dont_show_again" }]),
    ];
    let p: TasteProfile | null = null;
    expect(() => {
      p = replay(fresh(), events, catalog);
    }).not.toThrow();
    expect(p).toEqual(replay(fresh(), [answer(A2, "crave"), answer(A3, "would_order")], catalog));
  });

  it("undoing the Crave that blocked a ceiling lets the ceiling apply on replay", () => {
    // With A2 (chili 0.5) loved, a Too spicy on WARM (0.45) sets nothing; without A2 it sets 0.45 - 0.05 = 0.40.
    const events: TasteEvent[] = [answer(A2, "crave"), answer(WARM, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }])];
    expect(ceiling(replay(fresh(), events, catalog), "chili_heat")).toBeNull();
    expect(ceiling(undo(fresh(), events, 0, catalog), "chili_heat")?.value).toBeCloseTo(0.4, 12);
  });
});
