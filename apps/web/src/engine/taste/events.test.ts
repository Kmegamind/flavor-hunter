// Issue #242: event rules AC-12-04 to AC-12-08, and replay / undo (rule 4: every signal can be undone).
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
  applyEvent,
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

/** The (country, family) cell under the eaten rule is either FAMILY or FAMILY x COUNTRY (open question 2). */
function expectFamilyCell(actual: number, family: number, country: number) {
  const ok = [family, family * country].some((v) => Math.abs(actual - v) < 1e-12);
  expect(ok, `expected ${family} or ${family * country}, got ${actual}`).toBe(true);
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
    const after = applyEvent(before, answer(A1, "crave"), catalog);
    expect(after.anchors).toEqual([{ version_id: A1.version_id, weight: K.W_CRAVE }]);
    expect(after.answers).toEqual({ [A1.version_id]: K.V_CRAVE });
    expect(changed(before, after)).toEqual(["anchors", "answers", "p_eaten_adj"]);
  });

  it("an onboarding favourite counts as Crave", () => {
    const viaFav = applyEvent(fresh(), { kind: "favourite", version_id: A2.version_id }, catalog);
    const viaCrave = applyEvent(fresh(), answer(A2, "crave"), catalog);
    expect(tasteOnly(viaFav)).toEqual(tasteOnly(viaCrave));
    expect(viaFav.anchors).toEqual([{ version_id: A2.version_id, weight: K.W_CRAVE }]);
  });

  it("Would order adds an anchor with W_LIKE and answers[d] = V_LIKE", () => {
    const before = fresh();
    const after = applyEvent(before, answer(A3, "would_order"), catalog);
    expect(after.anchors).toEqual([{ version_id: A3.version_id, weight: K.W_LIKE }]);
    expect(after.answers).toEqual({ [A3.version_id]: K.V_LIKE });
    expect(changed(before, after)).toEqual(["anchors", "answers", "p_eaten_adj"]);
  });

  it("Wouldn't order sets answers[d] = V_NO and adds d to downranked; no anchor, nothing excluded", () => {
    const before = fresh();
    const after = applyEvent(before, answer(N1, "wouldnt_order"), catalog);
    expect(after.answers).toEqual({ [N1.version_id]: K.V_NO });
    expect(after.downranked).toEqual([N1.version_id]);
    expect(after.anchors).toEqual([]);
    expect(after.excluded).toEqual([]);
    expect(changed(before, after)).toEqual(["answers", "downranked", "p_eaten_adj"]);
  });

  it("does not mutate the profile it is given", () => {
    const before = deepFreeze(applyEvent(fresh(), answer(A1, "crave"), catalog));
    const snapshot = JSON.stringify(before);
    applyEvent(before, answer(N1, "wouldnt_order", [{ kind: "too_much", dim: "umami" }]), catalog);
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});

describe("reason chips on Wouldn't order (AC-12-05)", () => {
  /** A2 (chili_heat 0.5, sweet 0.6) is a Crave anchor in every case below. */
  const withAnchor = () => applyEvent(fresh(), answer(A2, "crave"), catalog);

  it("maps Too spicy to chili_heat and Too sweet to sweet", () => {
    expect(DIM_CHIPS.too_spicy).toBe("chili_heat");
    expect(DIM_CHIPS.too_sweet).toBe("sweet");
  });

  it("a dim chip sets ceilings[k] = d[k] - CEIL_MARGIN, with the dish that set it, and changes nothing else", () => {
    const start = withAnchor();
    const plain = applyEvent(start, answer(HOT, "wouldnt_order"), catalog);
    const chip = applyEvent(start, answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: DIM_CHIPS.too_spicy }]), catalog);
    // HOT chili_heat 0.7 - CEIL_MARGIN 0.05 = 0.65; anchor A2 has 0.5 < 0.7, so the ceiling is set.
    expect(ceiling(chip, "chili_heat")?.value).toBeCloseTo(0.65, 12);
    expect(ceiling(chip, "chili_heat")?.set_by).toBe(HOT.version_id);
    expect(changed(plain, chip)).toEqual(["ceilings"]);
  });

  it("does not set the ceiling when an anchor sits at or above the dish on that dim", () => {
    const start = withAnchor();
    // WARM chili_heat 0.45 <= A2's 0.5: no ceiling.
    const below = applyEvent(start, answer(WARM, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(ceiling(below, "chili_heat")).toBeNull();
    // Equal (a[k] >= d[k]) also keeps the ceiling off.
    const equalDish = variant(HOT, "hot/equal", { chili_heat: 0.5 });
    const cat = catalogOf([...catalog.values(), equalDish]);
    const equal = applyEvent(start, answer(equalDish, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), cat);
    expect(ceiling(equal, "chili_heat")).toBeNull();
  });

  it("Too sweet uses the same rule on sweet (anchor A2 sweet 0.6 sits above HOT's 0.5)", () => {
    const p = applyEvent(withAnchor(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "sweet" }]), catalog);
    expect(ceiling(p, "sweet")).toBeNull();
    const noAnchor = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "sweet" }]), catalog);
    expect(ceiling(noAnchor, "sweet")?.value).toBeCloseTo(0.45, 12); // 0.50 - 0.05
  });

  it("a salty chip records a learned salty ceiling set by the dish (how wide it blocks: filter.test.ts, AC-12-14)", () => {
    const plain = applyEvent(fresh(), answer(HOT, "wouldnt_order"), catalog);
    const p = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }]), catalog);
    expect(ceiling(p, "salty")).not.toBeNull();
    expect(ceiling(p, "salty")?.set_by).toBe(HOT.version_id);
    expect(changed(plain, p)).toEqual(["ceilings"]);
  });

  it("serving_temp has no role, so no chip sets a ceiling on it (AC-11-23)", () => {
    let p: TasteProfile | null = null;
    try {
      p = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "serving_temp" }]), catalog);
    } catch {
      p = null; // refusing the chip is also fine
    }
    if (p) expect(ceiling(p, "serving_temp")).toBeNull();
  });

  it("bitter gets a learned ceiling like other dims (AC-12-15)", () => {
    const p = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }]), catalog);
    expect(ceiling(p, "bitter")?.value).toBeCloseTo(0.35, 12); // HOT bitter 0.40 - 0.05
    expect(ceiling(p, "bitter")?.set_by).toBe(HOT.version_id);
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
    const plain = applyEvent(fresh(), answer(CORIANDER_REQUIRED, "wouldnt_order"), catalog);
    const chip = applyEvent(
      fresh(),
      answer(CORIANDER_REQUIRED, "wouldnt_order", [{ kind: "avoid_ingredient", ingredient: "coriander" }]),
      catalog,
    );
    expect(chip.avoid_ingredients).toEqual(["coriander"]);
    expect(changed(plain, chip)).toEqual(["avoid_ingredients"]);
  });

  it("Don't show again adds the dish to excluded; it and every twin with sim >= TWIN_SIM are filtered out", () => {
    const plain = applyEvent(fresh(), answer(N1, "wouldnt_order"), catalog);
    const p = applyEvent(fresh(), answer(N1, "wouldnt_order", [{ kind: "dont_show_again" }]), catalog);
    expect(p.excluded).toEqual([N1.version_id]);
    expect(changed(plain, p)).toEqual(["excluded"]);
    const ctx = { catalog, isEligible: () => true };
    // X4 is N1's twin: sim(X4, N1) = 8048/8400 = 0.958095... >= TWIN_SIM 0.8 (tests.md, step 3).
    expect(filterCandidate(X4, p, ctx)).toEqual({ keep: false, reason: "excluded" });
    expect(filterCandidate(N1, p, ctx).keep).toBe(false);
    // X1 is not: sim(X1, N1) = 3552/8400 = 0.422857...
    expect(filterCandidate(X1, p, ctx)).toEqual({ keep: true });
  });

  it("only Don't show again excludes: other chips leave excluded empty", () => {
    const p = applyEvent(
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
    const start = applyEvent(fresh(), answer(A1, "crave"), catalog);
    const p = applyEvent(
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
      applyEvent(
        fresh(),
        answer(MAPO_SICHUAN, "wouldnt_order", [{ kind: "not_my_version", other_version_id: A1.version_id }]),
        catalog,
      ),
    ).toThrow();
  });
});

describe("No impression (AC-12-06)", () => {
  it("changes no taste field, only p_eaten_adj", () => {
    const before = replay(fresh(), [answer(A1, "crave"), answer(N1, "wouldnt_order")], catalog);
    const after = applyEvent(before, answer(X1, "no_impression"), catalog);
    expect(tasteOnly(after)).toEqual(tasteOnly(before));
    expect(changed(before, after)).toEqual(["p_eaten_adj"]);
  });

  it("changes no taste field even when it follows a chip that set a ceiling", () => {
    const before = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    const after = applyEvent(before, answer(WARM, "no_impression"), catalog);
    expect(tasteOnly(after)).toEqual(tasteOnly(before));
  });

  it("multiplies (country, family) by NOIMP_FAMILY_MULT and other families of that country by NOIMP_COUNTRY_MULT", () => {
    const p = applyEvent(fresh(), answer(X1, "no_impression"), catalog); // CN / braise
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
    ["saved", { kind: "saved", version_id: A1.version_id }],
  ];

  it.each(eatenEvents)(
    "%s multiplies (country, family) by EATEN_FAMILY_MULT and the country by EATEN_COUNTRY_MULT",
    (_name, e) => {
      const p = applyEvent(fresh(), e, catalog); // A1 is CN / braise
      expectFamilyCell(pEatenAdjustment(p, "CN", "braise"), K.EATEN_FAMILY_MULT, K.EATEN_COUNTRY_MULT);
      expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(1.1, 12);
      expect(pEatenAdjustment(p, JP_NOODLE.country, JP_NOODLE.family)).toBe(1);
    },
  );

  it.each(["eat_this", "cooked", "saved"] as const)("%s changes no taste field", (kind) => {
    const before = applyEvent(fresh(), answer(A2, "crave"), catalog);
    const after = applyEvent(before, { kind, version_id: A1.version_id }, catalog);
    expect(tasteOnly(after)).toEqual(tasteOnly(before));
  });

  it("a favourite is an eaten signal too (it counts as Crave)", () => {
    const p = applyEvent(fresh(), { kind: "favourite", version_id: A1.version_id }, catalog);
    expect(pEatenAdjustment(p, "CN", "stirfry")).toBeCloseTo(1.1, 12);
  });

  it("caps P(eaten) at P_CAP after the personal adjustment", () => {
    const p = applyEvent(fresh(), { kind: "eat_this", version_id: A1.version_id }, catalog); // CN / braise
    expect(adjustedPEaten(0.5, p, "CN", "stirfry")).toBeCloseTo(0.55, 12); // 0.5 x 1.1, under the cap
    expect(adjustedPEaten(0.8, p, "CN", "stirfry")).toBeCloseTo(0.88, 12); // 0.8 x 1.1 = 0.88 < 0.95
    expect(adjustedPEaten(0.9, p, "CN", "stirfry")).toBe(K.P_CAP); // 0.9 x 1.1 = 0.99 -> 0.95
    expect(adjustedPEaten(0.8, p, "CN", "braise")).toBe(K.P_CAP); // 0.8 x at least 1.3 = 1.04 -> 0.95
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
    const start = applyEvent(fresh(), answer(A2, "crave"), catalog);
    const moved = replay(start, [answer(A1, from), { kind: "list_move", version_id: A1.version_id, to }], catalog);
    const direct = applyEvent(start, answer(A1, to), catalog);
    expect(tasteOnly(moved)).toEqual(tasteOnly(direct));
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
    ["saved", { kind: "saved", version_id: A1.version_id }],
    ["list move", { kind: "list_move", version_id: A3.version_id, to: "wouldnt_order" }],
  ];

  it("replay folds applyEvent over the events", () => {
    const stepwise = prior.reduce((p, e) => applyEvent(p, e, catalog), fresh());
    expect(replay(fresh(), prior, catalog)).toEqual(stepwise);
  });

  it.each(each)("applying then undoing %s restores the previous state", (_n, e) => {
    const before = replay(fresh(), prior, catalog);
    const after = applyEvent(before, e, catalog);
    expect(after).not.toEqual(before);
    expect(undo(fresh(), [...prior, e], prior.length, catalog)).toEqual(before);
  });

  it("undoing an earlier event equals replaying without it", () => {
    const events = [...prior, answer(A1, "crave"), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }])];
    expect(undo(fresh(), events, 1, catalog)).toEqual(replay(fresh(), events.filter((_, i) => i !== 1), catalog));
  });

  it("undoing the Crave that blocked a ceiling lets the ceiling apply on replay", () => {
    // With A2 (chili 0.5) loved, a Too spicy on WARM (0.45) sets nothing; without A2 it sets 0.45 - 0.05 = 0.40.
    const events: TasteEvent[] = [answer(A2, "crave"), answer(WARM, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }])];
    expect(ceiling(replay(fresh(), events, catalog), "chili_heat")).toBeNull();
    expect(ceiling(undo(fresh(), events, 0, catalog), "chili_heat")?.value).toBeCloseTo(0.4, 12);
  });
});
