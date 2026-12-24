// Issue #242: candidate filters before scoring (AC-12-12), the salty ceiling with its wide margin (AC-12-14) and the
// bitter ceiling and Today gate (AC-12-15). Spec: docs/features/12-taste-model.md. Synthetic fixture only.
//
// The dietary floor (07) is the shared eligibility function; the taste engine receives it as `isEligible` and must
// drop every dish it refuses (which includes unknown composition, AC-07) before any taste rule or score. Only
// single-cause cases are tested; which reason wins when several apply is not specified.
import { describe, expect, it } from "vitest";

import {
  A1,
  A2,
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
import { applyEvent, createProfile, filterCandidate, replay, type TasteEvent, type TasteProfile } from "./index";

const fresh = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const answer = (
  d: { version_id: string },
  a: "crave" | "would_order" | "wouldnt_order" | "no_impression",
  chips?: Extract<TasteEvent, { kind: "answer" }>["chips"],
): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer: a, ...(chips ? { chips } : {}) });

/** Probes: copies of X2 (chili 0.50, salty 0.50, bitter 0) with one layer-1 value changed. */
const probe = (id: string, o: Parameters<typeof variant>[2]) => variant(X2, `probe/${id}`, o);
const SALTY_080 = probe("salty080", { salty: 0.8 });
const SALTY_085 = probe("salty085", { salty: 0.85 });
const SALTY_100 = probe("salty100", { salty: 1.0 });
const CHILI_070 = probe("chili070", { chili_heat: 0.7 });
const CHILI_060 = probe("chili060", { chili_heat: 0.6 });
const BITTER_050 = probe("bitter050", { bitter: 0.5 });
const BITTER_030 = probe("bitter030", { bitter: 0.3 });
/** HOT under another id, so it is not "already answered". */
const HOT_COPY = variant(HOT, "probe/hot-copy");
const PROBES: SyntheticDish[] = [SALTY_080, SALTY_085, SALTY_100, CHILI_070, CHILI_060, BITTER_050, BITTER_030, HOT_COPY];

const catalog = catalogOf([...catalogOf().values(), ...PROBES]);
const allEligible = { catalog, isEligible: () => true };

describe("filters before scoring (AC-12-12)", () => {
  it("keeps an unanswered candidate that breaks no rule", () => {
    expect(filterCandidate(X1, fresh(), allEligible)).toEqual({ keep: true });
  });

  it("drops a dish the dietary floor refuses, even the closest match to a loved dish", () => {
    const p = applyEvent(fresh(), answer(A1, "crave"), catalog);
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
    const p = applyEvent(
      fresh(),
      answer(HOT, "wouldnt_order", [{ kind: "avoid_ingredient", ingredient: "coriander" }]),
      catalog,
    );
    expect(filterCandidate(CORIANDER_REQUIRED, p, allEligible)).toEqual({ keep: false, reason: "avoid_ingredient" });
    expect(filterCandidate(CORIANDER_OPTIONAL, p, allEligible)).toEqual({ keep: true });
  });

  it("drops a dish above a learned ceiling and keeps one below it", () => {
    // Too spicy on HOT (chili 0.70), no anchor at or above it: ceiling 0.70 - 0.05 = 0.65.
    const p = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(filterCandidate(CHILI_070, p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
    expect(filterCandidate(CHILI_060, p, allEligible)).toEqual({ keep: true });
  });

  it("drops an excluded dish and its twins (sim >= TWIN_SIM), keeps a non-twin", () => {
    const p = applyEvent(fresh(), answer(N1, "wouldnt_order", [{ kind: "dont_show_again" }]), catalog);
    expect(filterCandidate(X4, p, allEligible)).toEqual({ keep: false, reason: "excluded" }); // sim 0.958...
    expect(filterCandidate(X1, p, allEligible)).toEqual({ keep: true }); // sim 0.4229...
  });

  it("a Wouldn't order without Don't show again excludes nothing (its twin stays, only down-ranked)", () => {
    const p = applyEvent(fresh(), answer(N1, "wouldnt_order"), catalog);
    expect(filterCandidate(X4, p, allEligible)).toEqual({ keep: true });
  });

  it.each(["crave", "would_order", "wouldnt_order"] as const)("drops a dish already answered %s", (a) => {
    const p = applyEvent(fresh(), answer(A1, a), catalog);
    expect(filterCandidate(A1, p, allEligible)).toEqual({ keep: false, reason: "answered" });
  });
});

describe("salty: ceiling only, with the wide margin (AC-12-14)", () => {
  // Too salty on HOT (salty 0.80). For any other dim, a dish at the triggering value is dropped (ceiling d - 0.05).
  // For salty a dish is blocked only when far above: kept at 0.80 and 0.85, dropped at 1.00. The exact salty
  // threshold (0.80 + 0.10 or 0.80 + 0.15) is open question 1 in tests.md, so no value between is tested.
  const p = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "salty" }]), catalog);

  it("keeps a dish as salty as the one turned down, and one slightly saltier", () => {
    expect(filterCandidate(HOT_COPY, p, allEligible)).toEqual({ keep: true });
    expect(filterCandidate(SALTY_080, p, allEligible)).toEqual({ keep: true });
    expect(filterCandidate(SALTY_085, p, allEligible)).toEqual({ keep: true });
  });

  it("drops a dish far above the learned salty ceiling", () => {
    expect(filterCandidate(SALTY_100, p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
  });

  it("by contrast, a dim with the normal margin drops a dish at the triggering value", () => {
    const q = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "chili_heat" }]), catalog);
    expect(filterCandidate(HOT_COPY, q, allEligible)).toEqual({ keep: false, reason: "ceiling" });
  });
});

describe("bitter: learned ceiling and the Today gate (AC-12-15)", () => {
  it("a bitter ceiling drops a more bitter dish and keeps a less bitter one", () => {
    // Too bitter on HOT (bitter 0.40): ceiling 0.40 - 0.05 = 0.35.
    const p = applyEvent(fresh(), answer(HOT, "wouldnt_order", [{ kind: "too_much", dim: "bitter" }]), catalog);
    expect(filterCandidate(BITTER_050, p, allEligible)).toEqual({ keep: false, reason: "ceiling" });
    expect(filterCandidate(BITTER_030, p, allEligible)).toEqual({ keep: true });
  });

  it("no bitter-led dish enters Today before the user has answered one", () => {
    const p = replay(fresh(), [answer(A1, "crave"), answer(A2, "would_order")], catalog);
    expect(filterCandidate(BITTER_LED, p, { ...allEligible, surface: "today" })).toEqual({
      keep: false,
      reason: "bitter_gate",
    });
    expect(filterCandidate(X1, p, { ...allEligible, surface: "today" })).toEqual({ keep: true });
  });

  it("the gate is for Today only: the swipe stack may still ask about a bitter-led dish", () => {
    expect(filterCandidate(BITTER_LED, fresh(), { ...allEligible, surface: "swipe" })).toEqual({ keep: true });
  });

  it.each(["crave", "would_order", "wouldnt_order"] as const)(
    "after the user answered a bitter-led dish %s, other bitter-led dishes may enter Today",
    (a) => {
      const p = applyEvent(fresh(), answer(BITTER_LED_2, a), catalog);
      expect(filterCandidate(BITTER_LED, p, { ...allEligible, surface: "today" })).toEqual({ keep: true });
    },
  );
});
