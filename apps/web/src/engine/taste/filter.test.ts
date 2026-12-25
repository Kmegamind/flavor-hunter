// Issue #242: candidate filters before scoring (AC-12-12), the salty ceiling with its wide margin (AC-12-14) and the
// bitter ceiling and Today gate with bitter-led derived from BITTER_LED_MIN (AC-12-15), as rewritten by the owner
// decisions of 2026-12-24. Spec: docs/features/12-taste-model.md. Synthetic fixture only.
//
// The dietary floor (07) is the shared eligibility function; the taste engine receives it as `isEligible` and must
// drop every dish it refuses (which includes unknown composition, AC-07) before any taste rule or score. Only
// single-cause cases are tested; which reason wins when several apply is not specified.
import { describe, expect, it } from "vitest";

import {
  A1,
  A2,
  A3,
  BITTER_LED,
  BITTER_LED_2,
  CORIANDER_OPTIONAL,
  CORIANDER_REQUIRED,
  HOT,
  N1,
  X1,
  X2,
  X4,
  catalogOf,
  variant,
  type SyntheticDish,
} from "../../../tests/taste/fixtures";
import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { applyAnswer, createProfile, filterCandidate, replay, type TasteEvent, type TasteProfile } from "./index";

const fresh = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const answer = (
  d: { version_id: string },
  a: "crave" | "would_order" | "wouldnt_order" | "no_impression",
  chips?: Extract<TasteEvent, { kind: "answer" }>["chips"],
): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer: a, ...(chips ? { chips } : {}) });

/** Probes: copies of X2 (chili 0.50, salty 0.50, bitter 0) with one layer-1 value changed. */
const probe = (id: string, o: Parameters<typeof variant>[2]) => variant(X2, `probe/${id}`, o);
const CHILI_070 = probe("chili070", { chili_heat: 0.7 });
const CHILI_066 = probe("chili066", { chili_heat: 0.66 });
const CHILI_060 = probe("chili060", { chili_heat: 0.6 });
const BITTER_050 = probe("bitter050", { bitter: 0.5 });
const BITTER_030 = probe("bitter030", { bitter: 0.3 });
/** At the bitter-led boundary (BITTER_LED_MIN, 0.50 today) and just under it (0.45 today), AC-12-15. */
const BITTER_AT_MIN = probe("bitter-at-min", { bitter: K.BITTER_LED_MIN });
const BITTER_JUST_BELOW = probe("bitter-just-below", { bitter: K.BITTER_LED_MIN - 0.05 });
/** Same two, for "the user answered one" (an answered dish is itself filtered as answered). */
const BITTER_AT_MIN_2 = probe("bitter-at-min-2", { bitter: K.BITTER_LED_MIN });
const BITTER_JUST_BELOW_2 = probe("bitter-just-below-2", { bitter: K.BITTER_LED_MIN - 0.05 });
/** HOT under another id, so it is not "already answered". */
const HOT_COPY = variant(HOT, "probe/hot-copy");

// Salty block point: the AC-12-14 worked example (owner decision 2026-12-24). A salty chip on HOT (salty 0.80) sets
// the salty ceiling to 0.80 - CEIL_MARGIN = 0.75; a dish x is blocked only when x.salty > 0.75 + SALTY_CEIL_MARGIN
// = 0.90 (in JS 0.8 - 0.05 + 0.15 is exactly 0.9). The coordinator is double-checking this reading with the owner:
// if it shifts, change only these lists.
const SALTY_KEPT = [0.8, 0.85, 0.9] as const;
const SALTY_BLOCKED = [0.95, 1.0] as const;
/** After a Crave on a dish at salty 0.85 lifts the ceiling to 0.85 (AC-12-22): block point 1.00, so these stay. */
const SALTY_LIFT_TO = 0.85;
const SALTY_KEPT_AFTER_LIFT = [0.95, 1.0] as const;
const saltyProbe = (v: number) => probe(`salty${Math.round(v * 100)}`, { salty: v });
const SALTY_PROBES = [...new Set([...SALTY_KEPT, ...SALTY_BLOCKED, ...SALTY_KEPT_AFTER_LIFT])].map(saltyProbe);
const SALTY_LIFTER = variant(A1, "probe/salty-lifter", { salty: SALTY_LIFT_TO });
const saltyAt = (v: number) => SALTY_PROBES.find((d) => d.dims.salty === v) as SyntheticDish;

const PROBES: SyntheticDish[] = [
  CHILI_070,
  CHILI_066,
  CHILI_060,
  BITTER_050,
  BITTER_030,
  BITTER_AT_MIN,
  BITTER_JUST_BELOW,
  BITTER_AT_MIN_2,
  BITTER_JUST_BELOW_2,
  HOT_COPY,
  SALTY_LIFTER,
  ...SALTY_PROBES,
];

const catalog = catalogOf([...catalogOf().values(), ...PROBES]);
const allEligible = { catalog, isEligible: () => true };

describe("filters before scoring (AC-12-12)", () => {
  it("keeps an unanswered candidate that breaks no rule", () => {
    expect(filterCandidate(X1, fresh(), allEligible)).toEqual({ keep: true });
  });

  it("drops a dish the dietary floor refuses, even the closest match to a loved dish", () => {
    const p = applyAnswer(fresh(), answer(A1, "crave"), catalog);
    const refuses = (d: { version_id: string }) => d.version_id !== X1.version_id;
    expect(filterCandidate(X1, p, { catalog, isEligible: refuses })).toEqual({ keep: false, reason: "dietary" });
    expect(filterCandidate(X2, p, { catalog, isEligible: refuses })).toEqual({ keep: true });
  });

  it("asks the dietary floor about the dish itself (version row), never only its concept", () => {
    const seen: string[] = [];
    filterCandidate(X1, fresh(), {
      catalog,
      isEligible: (d: { version_id: string }) => {
        seen.push(d.version_id);
        return true;
      },
    });
    expect(seen).toContain(X1.version_id);
  });

  it("drops a dish with an avoid ingredient that is not optional, keeps one where it is optional", () => {
    const p = applyAnswer(
      fresh(),
      answer(HOT, "wouldnt_order", [{ kind: "avoid_ingredient", ingredient: "coriander" }]),
      catalog,
    );
    expect(filterCandidate(CORIANDER_REQUIRED, p, allEligible)).toEqual({ keep: false, reason: "avoid_ingredient" });
    expect(filterCandidate(CORIANDER_OPTIONAL, p, allEligible)).toEqual({ keep: true });
  });

  it("drops a dish above a learned ceiling and keeps one below it", () => {
    // Too spicy on HOT (chili 0.70), no anchor at or above it: ceiling 0.70 - 0.05 = 0.65.
    const p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(filterCandidate(CHILI_070, p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
    expect(filterCandidate(CHILI_060, p, allEligible)).toEqual({ keep: true });
  });

  it("a non-salty dim gets no margin: chili 0.66 over a 0.65 ceiling is dropped (AC-12-12)", () => {
    const p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(filterCandidate(CHILI_066, p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
  });

  it("drops an excluded dish and its twins (sim >= TWIN_SIM), keeps a non-twin", () => {
    const p = applyAnswer(fresh(), answer(N1, "wouldnt_order", [{ kind: "dont_show_again" }]), catalog);
    expect(filterCandidate(X4, p, allEligible)).toEqual({ keep: false, reason: "excluded" }); // sim 7544/8400 = 0.898... (#268)
    expect(filterCandidate(X1, p, allEligible)).toEqual({ keep: true }); // sim 0.4229...
  });

  it("a Wouldn't order without Don't show again excludes nothing (its twin stays, only down-ranked)", () => {
    const p = applyAnswer(fresh(), answer(N1, "wouldnt_order"), catalog);
    expect(filterCandidate(X4, p, allEligible)).toEqual({ keep: true });
  });

  it.each(["crave", "would_order", "wouldnt_order"] as const)("drops a dish already answered %s", (a) => {
    const p = applyAnswer(fresh(), answer(A1, a), catalog);
    expect(filterCandidate(A1, p, allEligible)).toEqual({ keep: false, reason: "answered" });
  });

  // #243 review round 1 finding 3 (AC-12-12, rewritten 2026-12-24): the answered clause applies to new Swipe cards
  // only; on Today the familiar slot may use Liked dishes (AC-12-16) and a Wouldn't order dish is only down-ranked.
  it.each(["crave", "would_order", "wouldnt_order"] as const)(
    "the answered clause is Swipe only: a dish answered %s is kept on Today and dropped on Swipe",
    (a) => {
      const p = applyAnswer(fresh(), answer(A1, a), catalog);
      expect(filterCandidate(A1, p, { ...allEligible, surface: "today" })).toEqual({ keep: true });
      expect(filterCandidate(A1, p, { ...allEligible, surface: "swipe" })).toEqual({ keep: false, reason: "answered" });
    },
  );
});

describe("salty block point: AC-12-14 worked example (chip on 0.80 -> ceiling 0.75 -> 0.90 kept, 0.95 blocked)", () => {
  // Every number of this reading sits in SALTY_KEPT / SALTY_BLOCKED / SALTY_KEPT_AFTER_LIFT at the top of the file.
  const p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }]), catalog);

  it("the salty chip stores the ceiling d.salty - CEIL_MARGIN = 0.75, like any dim chip", () => {
    const c = (p.ceilings as unknown as Record<string, { value: number; set_by: string } | null | undefined>).salty;
    expect(c?.value).toBeCloseTo(0.75, 12);
    expect(c?.set_by).toBe(HOT.version_id);
  });

  it("keeps the dish turned down (HOT, 0.80, under another id)", () => {
    expect(filterCandidate(HOT_COPY, p, allEligible)).toEqual({ keep: true });
  });

  it.each(SALTY_KEPT)("keeps a dish at salty %s (not > 0.75 + SALTY_CEIL_MARGIN = 0.90)", (v) => {
    expect(filterCandidate(saltyAt(v), p, allEligible)).toEqual({ keep: true });
  });

  it.each(SALTY_BLOCKED)("drops a dish at salty %s (> 0.90)", (v) => {
    expect(filterCandidate(saltyAt(v), p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
  });

  it("with no salty ceiling, salty blocks nothing: a dish at salty 1.00 is kept (also beside another ceiling)", () => {
    expect(filterCandidate(saltyAt(1.0), fresh(), allEligible)).toEqual({ keep: true });
    const chili = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(filterCandidate(saltyAt(1.0), chili, allEligible)).toEqual({ keep: true });
  });

  it("after a Crave lifts the salty ceiling to 0.85 (AC-12-22), the block point moves: 0.95 and 1.00 are kept", () => {
    const lifted = applyAnswer(p, answer(SALTY_LIFTER, "crave"), catalog);
    const c = (lifted.ceilings as unknown as Record<string, { value: number; set_by: string } | null | undefined>).salty;
    expect(c?.value).toBeCloseTo(SALTY_LIFT_TO, 12); // a salty value above 1.00 cannot exist, so check the store
    expect(c?.set_by).toBe(SALTY_LIFTER.version_id);
    for (const v of SALTY_KEPT_AFTER_LIFT) expect(filterCandidate(saltyAt(v), lifted, allEligible)).toEqual({ keep: true });
  });

  it("by contrast, a dim with the normal margin drops a dish at the triggering value", () => {
    const q = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(filterCandidate(HOT_COPY, q, allEligible)).toEqual({ keep: false, reason: "ceiling" });
  });
});

describe("floating-point boundaries on the 0.05 catalog grid (AC-12-05, AC-12-12, AC-12-14; review round 1 finding 1)", () => {
  // Catalog dims sit on a 0.05 grid (11-data-model.md). Expected values are grid steps written as n x 5 / 100 (one
  // correctly rounded decimal), never by repeating d - CEIL_MARGIN in floating point: 0.7 - 0.05 is 0.6499999999999999,
  // and a dish at 0.65 must still be kept (0.65 > 0.65 is false).
  const grid = (n: number) => (n * 5) / 100;
  const at = (id: string, dim: "chili_heat" | "salty", v: number) => variant(X2, `grid/${id}`, { [dim]: v });
  const chipOn = (dim: "chili_heat" | "salty", v: number) => {
    const chipDish = at(`chip-${dim}-${v}`, dim, v);
    const cands = new Map<number, SyntheticDish>();
    for (let n = 0; n <= 20; n++) cands.set(grid(n), at(`cand-${dim}-${n}`, dim, grid(n)));
    const cat = catalogOf([...catalog.values(), chipDish, ...cands.values()]);
    const p = applyAnswer(fresh(), answer(chipDish, "wouldnt_order", [{ kind: "too_much", dim }]), cat);
    const verdict = (value: number) =>
      filterCandidate(cands.get(value) as SyntheticDish, p, { catalog: cat, isEligible: () => true });
    return verdict;
  };

  it("Too spicy on a dish at 0.70 keeps a dish at 0.65 and drops one at 0.70", () => {
    const verdict = chipOn("chili_heat", 0.7);
    expect(verdict(0.65)).toEqual({ keep: true });
    expect(verdict(0.7)).toEqual({ keep: false, reason: "ceiling" });
  });

  it("a salty chip on a dish at 0.70 keeps salty 0.80 (0.65 + 0.15) and drops 0.85", () => {
    const verdict = chipOn("salty", 0.7);
    expect(verdict(0.8)).toEqual({ keep: true });
    expect(verdict(0.85)).toEqual({ keep: false, reason: "ceiling" });
  });

  // Chip values 0.10 to 1.00 (grid steps 2 to 20). The margins as whole grid steps, from the config:
  // CEIL_MARGIN 0.05 = 1 step, SALTY_CEIL_MARGIN 0.15 = 3 steps, so the salty block point is n - 1 + 3 = n + 2.
  const STEPS = Array.from({ length: 19 }, (_, i) => i + 2);
  const C = Math.round(K.CEIL_MARGIN * 20);
  const S = Math.round(K.SALTY_CEIL_MARGIN * 20);

  it.each(STEPS.map((n) => [grid(n), grid(n - C), grid(n - C + 1)]))(
    "normal dim: Too spicy on %s keeps the dish at %s (the ceiling) and drops the next step %s",
    (v, keep, drop) => {
      const verdict = chipOn("chili_heat", v);
      expect(verdict(keep), `kept at ${keep}`).toEqual({ keep: true });
      expect(verdict(drop), `dropped at ${drop}`).toEqual({ keep: false, reason: "ceiling" });
    },
  );

  it.each(STEPS.map((n) => [grid(n), n - C + S <= 20 ? grid(n - C + S) : 1, n - C + S + 1 <= 20 ? grid(n - C + S + 1) : null]))(
    "salty: a chip on %s keeps the dish at %s (ceiling + SALTY_CEIL_MARGIN, or 1.00) and drops the next step %s (null: it would be above 1.00)",
    (v, keep, drop) => {
      const verdict = chipOn("salty", v);
      expect(verdict(keep), `kept at ${keep}`).toEqual({ keep: true });
      if (drop !== null) expect(verdict(drop), `dropped at ${drop}`).toEqual({ keep: false, reason: "ceiling" });
    },
  );
});

describe("bitter: learned ceiling and the Today gate (AC-12-15)", () => {
  it("a bitter ceiling drops a more bitter dish and keeps a less bitter one", () => {
    // Too bitter on HOT (bitter 0.40): ceiling 0.40 - 0.05 = 0.35.
    const p = applyAnswer(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }]), catalog);
    expect(filterCandidate(BITTER_050, p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
    expect(filterCandidate(BITTER_030, p, allEligible)).toEqual({ keep: true });
  });

  const today = { ...allEligible, surface: "today" as const };

  it("no bitter-led dish enters Today before the user has answered one", () => {
    const p = replay(fresh(), [answer(A1, "crave"), answer(A2, "would_order")], catalog);
    expect(filterCandidate(BITTER_LED, p, today)).toEqual({ keep: false, reason: "bitter_gate" });
    expect(filterCandidate(X1, p, today)).toEqual({ keep: true });
  });

  it("bitter-led is bitter >= BITTER_LED_MIN: 0.50 is gated on Today (boundary), 0.45 is not", () => {
    const p = replay(fresh(), [answer(A1, "crave"), answer(A2, "would_order")], catalog); // no bitter ceiling
    expect(filterCandidate(BITTER_AT_MIN, p, today)).toEqual({ keep: false, reason: "bitter_gate" });
    expect(filterCandidate(BITTER_JUST_BELOW, p, today)).toEqual({ keep: true });
    expect(filterCandidate(BITTER_050, p, today)).toEqual({ keep: false, reason: "bitter_gate" });
  });

  it("bitter-led is derived from the bitter dim only: a catalog flag, if a row carried one, is ignored", () => {
    const p = fresh();
    const flaggedButMild = { ...BITTER_030, version_id: "probe/flag-true", bitter_led: true, gated: false };
    const unflaggedButBitter = { ...BITTER_AT_MIN, version_id: "probe/flag-false", bitter_led: false, gated: false };
    const cat = catalogOf([...catalog.values(), flaggedButMild, unflaggedButBitter]);
    const ctx = { catalog: cat, isEligible: () => true, surface: "today" as const };
    expect(filterCandidate(flaggedButMild, p, ctx)).toEqual({ keep: true });
    expect(filterCandidate(unflaggedButBitter, p, ctx)).toEqual({ keep: false, reason: "bitter_gate" });
  });

  it("the AC-12-15 Today gate does not apply on swipe (AC-03-03's GATED_UNLOCK rule is the batch builder's, tested there)", () => {
    // Three Crave / Would order answers (GATED_UNLOCK met, so AC-03-03 does not hide it either) but no bitter-led one:
    // Today still gates the dish, the swipe surface does not.
    const p = replay(fresh(), [answer(A1, "crave"), answer(A2, "would_order"), answer(A3, "crave")], catalog);
    expect(filterCandidate(BITTER_LED, p, today)).toEqual({ keep: false, reason: "bitter_gate" });
    expect(filterCandidate(BITTER_LED, p, { ...allEligible, surface: "swipe" })).toEqual({ keep: true });
  });

  it.each(["crave", "would_order", "wouldnt_order"] as const)(
    "after the user answered a bitter-led dish %s, other bitter-led dishes may enter Today",
    (a) => {
      const p = applyAnswer(fresh(), answer(BITTER_LED_2, a), catalog);
      expect(filterCandidate(BITTER_LED, p, today)).toEqual({ keep: true });
    },
  );

  it("answering a dish exactly at BITTER_LED_MIN opens the gate; answering one just below it does not", () => {
    const atMin = applyAnswer(fresh(), answer(BITTER_AT_MIN_2, "would_order"), catalog);
    expect(filterCandidate(BITTER_LED, atMin, today)).toEqual({ keep: true });
    const below = applyAnswer(fresh(), answer(BITTER_JUST_BELOW_2, "crave"), catalog);
    expect(filterCandidate(BITTER_LED, below, today)).toEqual({ keep: false, reason: "bitter_gate" });
  });

  it("No impression on a bitter-led dish does not count as answering one (coordinator default; open question for the owner)", () => {
    // No impression teaches nothing (AC-12-06), so the gate stays shut.
    const p = applyAnswer(fresh(), answer(BITTER_LED_2, "no_impression"), catalog);
    expect(filterCandidate(BITTER_LED, p, today)).toEqual({ keep: false, reason: "bitter_gate" });
  });
});
