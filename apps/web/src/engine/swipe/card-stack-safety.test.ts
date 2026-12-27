// Issue #243 [safety]: every card of the swipe card stack passes the shared eligibility function (AC-03-02, AC-03-30,
// AC-07-17, AC-12-10 step 0; CLAUDE.md hard rule: a dish breaking a rule, or with unknown composition for that rule,
// never appears). The stack is given the real `eligible()` from ../eligibility (no stub); the checks below use an
// oracle written from the 07 text that does not call `eligible()`, so a stack that skips or weakens the filter, on
// any slot (easy yes, coverage, twin, ceiling, surprise, the No impression staples), fails here.
// Interface of buildBatch: see card-stack.test.ts. Synthetic fixture only.
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { makeRules, randomRuleSet, seededRandom } from "../eligibility/test-fixtures";
import type { TasteEvent } from "../taste";
import { DIETARY_RULES, DIETARY_STATUSES, type DietaryRule, type DietaryStatus } from "../types";
import {
  STACK_FAV,
  STACK_FAV_TWINS,
  STACK_HOME,
  STACK_NONHOME,
  catalogOf,
  dish,
  toEligibilityDish,
  type SyntheticDish,
} from "../../../tests/taste/fixtures";
import { buildBatch, drawReplacement } from "./card-stack";

const NOW = "2026-12-24T12:00:00.000Z";
const BEFORE = "2026-12-01T12:00:00.000Z";
const asRow = (d: unknown): SyntheticDish => d as SyntheticDish;

/** Oracle from 07: a rule passes on `compatible`, or `omit_on_request` for Vegetarian, Vegan, No pork; halal needs pork `compatible`. */
const OMIT_OK: ReadonlySet<DietaryRule> = new Set<DietaryRule>(["vegetarian", "vegan", "pork_free"]);
function breaks(d: SyntheticDish, rules: readonly DietaryRule[]): DietaryRule | null {
  for (const r of rules) {
    const s = d.dietary[r];
    if (s === "compatible") continue;
    if (s === "omit_on_request" && OMIT_OK.has(r)) continue;
    return r;
  }
  if (rules.includes("halal") && d.dietary.pork_free !== "compatible") return "halal";
  return null;
}

interface Opts {
  kind: "onboarding" | "batch";
  seed: string;
  dishes: readonly SyntheticDish[];
  rules: readonly DietaryRule[];
  events?: readonly TasteEvent[];
  inBatch?: readonly { version_id: string; answer: "no_impression" | "would_order" }[];
}

function run(o: Opts) {
  const rules = makeRules(o.rules);
  return buildBatch({
    kind: o.kind,
    seed: o.seed,
    now: NOW,
    homes: ["CN"],
    events: (o.events ?? []).map((event) => ({ at: BEFORE, event })),
    catalog: catalogOf(o.dishes),
    isEligible: (d: unknown) => eligible(toEligibilityDish(asRow(d)), rules).ok,
    inBatch: o.inBatch ?? [],
  });
}

/** 90 rows, 20 countries (every 4th row Chinese), each rule `compatible` with p 0.6 and every other status with p 0.1. */
function randomCatalog(seed: number): SyntheticDish[] {
  const rand = seededRandom(seed);
  const countries = ["JP", "KR", "VN", "IN", "MX", "IT", "FR", "ET", "PE", "TR", "MA", "US", "GR", "ES", "LB", "BR", "PH", "ID", "TH"];
  const others = DIETARY_STATUSES.filter((s) => s !== "compatible");
  const status = (): DietaryStatus => (rand() < 0.6 ? "compatible" : others[Math.floor(rand() * others.length)]);
  return Array.from({ length: 90 }, (_, i) => {
    const cn = i % 4 === 0;
    return dish({
      id: `rnd${i}/common`,
      country: cn ? "CN" : countries[i % countries.length],
      family: `rnd_fam_${i % 30}`,
      pattern: `rnd_pat_${i % 25}`,
      carrier: ["broth", "dry_stirfry", "braise_sauce", "dressed"][i % 4],
      main: ["pork", "beef", "chicken", "fish", "tofu", "egg"][i % 6],
      aroma: [`rs_${i % 9}`, `rs_${(i + 4) % 9}`],
      format: ["plate_shared", "bowl_rice", "bowl_noodle"][i % 3],
      ...(cn ? { pop_home_CN: [0.95, 0.9, 0.75, 0.5][(i / 4) % 4] } : { pop_global: i % 5 === 0 ? 0.5 : 0.9 }),
      gated: i % 23 === 0,
      dims: i % 19 === 0 ? { bitter: 0.8 } : {},
      dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, status()])),
    });
  });
}

describe("[safety] every card passes the user's rules, for random rule sets (AC-03-02, AC-07-17)", () => {
  it("zero cards break a rule or have unknown composition for a rule, across slots, kinds and No impression streaks", () => {
    const rand = seededRandom(243);
    let cards = 0;
    let cardsUnderRules = 0;
    for (let trial = 0; trial < 240; trial += 1) {
      const dishes = randomCatalog(1000 + (trial % 12));
      const rules = randomRuleSet(rand);
      const kind = trial % 2 === 0 ? "onboarding" : "batch";
      const loved = dishes.slice(1, 4).map((d): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer: "crave" }));
      const events = trial % 3 === 0 ? loved : loved.slice(0, 1);
      const nonCn = dishes.filter((d) => d.country !== "CN" && !events.some((e) => e.version_id === d.version_id));
      const inBatch =
        trial % 4 === 1 ? nonCn.slice(0, 3).map((d) => ({ version_id: d.version_id, answer: "no_impression" as const })) : [];
      const byId = catalogOf(dishes);
      const r = run({ kind, seed: `t${trial}`, dishes, rules, events, inBatch });
      for (const c of r.cards) {
        const d = byId.get(c.version_id) as SyntheticDish;
        expect(breaks(d, rules), `trial ${trial}: ${c.version_id} (${c.slot}) under [${rules.join(", ")}]`).toBeNull();
        cards += 1;
        if (rules.length > 0) cardsUnderRules += 1;
      }
    }
    // Not vacuous: the stack did show cards, also to users with rules.
    expect(cards).toBeGreaterThan(500);
    expect(cardsUnderRules).toBeGreaterThan(200);
  });
});

describe("[safety] targeted: the slot that would pick the dish still never shows it", () => {
  it("unknown composition: a top home staple with egg_free unknown is never shown to an egg-free user (control: it is)", () => {
    const STAPLE = dish({
      id: "cnstaple_unknown/common",
      country: "CN",
      family: "cn_staple",
      pattern: "cn_staple_pat",
      carrier: "broth",
      main: "noodle",
      aroma: ["soy", "allium"],
      format: "bowl_noodle",
      pop_home_CN: 0.95,
      dietary: { egg_free: "unknown" },
    });
    const dishes = [STAPLE, STACK_HOME[9], ...STACK_NONHOME.slice(0, 12)];
    for (const seed of ["a", "b", "c", "d"]) {
      expect(run({ kind: "onboarding", seed, dishes, rules: ["egg_free"] }).cards.map((c) => c.version_id)).not.toContain(
        STAPLE.version_id,
      );
    }
    // Control: without the rule, the only top staple is the easy yes.
    expect(run({ kind: "onboarding", seed: "a", dishes, rules: [] }).cards[0]?.version_id).toBe(STAPLE.version_id);
  });

  it("a twin of the favourite that is not shellfish-free never shows to a shellfish-free user (control: it does)", () => {
    const [t1, ...rest] = STACK_FAV_TWINS;
    const BAD_TWIN = { ...t1, dietary: { ...t1.dietary, shellfish_free: "not_compatible" as const } };
    const dishes = [STACK_FAV, BAD_TWIN, ...rest.slice(0, 1), ...STACK_HOME.slice(0, 2), ...STACK_NONHOME.slice(0, 2)];
    const events: TasteEvent[] = [{ kind: "favourite", version_id: STACK_FAV.version_id }];
    for (const seed of ["a", "b", "c", "d"]) {
      const shown = run({ kind: "onboarding", seed, dishes, rules: ["shellfish_free"], events }).cards.map((c) => c.version_id);
      expect(shown).not.toContain(BAD_TWIN.version_id);
    }
    // Control: short pool, so without the rule every passing dish shows (AC-03-04).
    expect(run({ kind: "onboarding", seed: "a", dishes, rules: [], events }).cards.map((c) => c.version_id)).toContain(
      BAD_TWIN.version_id,
    );
  });

  it("after 3 No impressions, a home staple with halal unknown is not the switch-to-staples card (control: it is)", () => {
    const STAPLE = dish({
      id: "cnstaple_halal/common",
      country: "CN",
      family: "cn_staple_h",
      pattern: "cn_staple_h_pat",
      carrier: "broth",
      main: "beef",
      aroma: ["star_anise", "soy"],
      format: "bowl_noodle",
      pop_home_CN: 0.95,
      dietary: { halal: "unknown" },
    });
    // The only staple (P >= STAPLE_P): STACK_HOME[8..11] have P 0.675.
    const dishes = [STAPLE, ...STACK_HOME.slice(8, 12), ...STACK_NONHOME.slice(0, 12)];
    const inBatch = STACK_NONHOME.slice(0, 3).map((d) => ({ version_id: d.version_id, answer: "no_impression" as const }));
    for (const seed of ["a", "b", "c", "d"]) {
      const shown = run({ kind: "onboarding", seed, dishes, rules: ["halal"], inBatch }).cards.map((c) => c.version_id);
      expect(shown).not.toContain(STAPLE.version_id);
    }
    expect(run({ kind: "onboarding", seed: "a", dishes, rules: [], inBatch }).cards[0]?.version_id).toBe(STAPLE.version_id);
  });

  it("the surprise card (exempt from the familiarity gate) is never a dish that breaks a rule", () => {
    const LOW_BAD = dish({
      id: "lowbad/common",
      country: "AU",
      family: "low_bad",
      pattern: "low_bad_pat",
      carrier: "broth",
      main: "beef",
      aroma: ["pepper", "thyme"],
      format: "bowl_soup",
      pop_global: 0.5, // 0.35: only the surprise slot may take it
      dietary: { vegan: "unknown" },
    });
    const dishes = [LOW_BAD, ...STACK_HOME.slice(0, 4), ...STACK_NONHOME.slice(0, 8)];
    for (const seed of ["a", "b", "c", "d", "e", "f"]) {
      const r = run({ kind: "batch", seed, dishes, rules: ["vegan"] });
      expect(r.cards.map((c) => c.version_id)).not.toContain(LOW_BAD.version_id);
    }
  });
});

// Issue #250 [safety] (AC-01-24, AC-07-17; review-safety finding 1): the onboarding No impression replacement card
// (drawReplacement) is a dish shown in Swipe, so it passes the user's rules like every other card. The same oracle
// and random rule sets as above; each trial draws up to ONBOARDING_REPLACEMENTS_MAX replacements in a row, each
// appended to the batch as the service does.
describe("[safety] every No impression replacement passes the user's rules, for random rule sets (#250; AC-01-24, AC-07-17)", () => {
  it("zero replacements break a rule or have unknown composition for a rule", () => {
    const rand = seededRandom(250);
    let drawn = 0;
    let drawnUnderRules = 0;
    for (let trial = 0; trial < 240; trial += 1) {
      const dishes = randomCatalog(2000 + (trial % 12));
      const rules = randomRuleSet(rand);
      const ruleSet = makeRules(rules);
      const byId = catalogOf(dishes);
      const input = {
        kind: "onboarding" as const,
        seed: `r${trial}`,
        now: NOW,
        homes: ["CN"],
        events: [] as { at: string; event: TasteEvent }[],
        catalog: byId,
        isEligible: (d: unknown) => eligible(toEligibilityDish(asRow(d)), ruleSet).ok,
        inBatch: [] as { version_id: string; answer: "no_impression" | "would_order" }[],
      };
      const batch = buildBatch(input).cards.map((c) => c.version_id);
      for (let n = 0; n < 3 && n < batch.length; n += 1) {
        const replaced = batch[n]!;
        input.inBatch.push({ version_id: replaced, answer: "no_impression" });
        const card = drawReplacement(input, batch, replaced);
        if (!card) break;
        const d = byId.get(card.version_id) as SyntheticDish;
        expect(breaks(d, rules), `trial ${trial}: replacement ${card.version_id} under [${rules.join(", ")}]`).toBeNull();
        expect(batch).not.toContain(card.version_id);
        batch.push(card.version_id);
        drawn += 1;
        if (rules.length > 0) drawnUnderRules += 1;
      }
    }
    // Not vacuous: replacements were drawn, also for users with rules.
    expect(drawn).toBeGreaterThan(200);
    expect(drawnUnderRules).toBeGreaterThan(100);
  });

  it("targeted: when only rule-breaking or unknown dishes are left, no replacement is drawn (control: without the rule one is)", () => {
    const safe = STACK_NONHOME.slice(0, 10);
    const bad = STACK_NONHOME.slice(10, 13).map((d, i) =>
      asRow({ ...d, dietary: { ...d.dietary, pork_free: i === 0 ? "not_compatible" : "unknown" } }),
    );
    const dishes = [...safe, ...bad];
    for (const [rules, expectDraw] of [
      [["pork_free"], false],
      [[], true],
    ] as const) {
      const ruleSet = makeRules([...rules]);
      const input = {
        kind: "onboarding" as const,
        seed: "only-bad-left",
        now: NOW,
        homes: ["CN"],
        events: [],
        catalog: catalogOf(dishes),
        isEligible: (d: unknown) => eligible(toEligibilityDish(asRow(d)), ruleSet).ok,
        inBatch: [{ version_id: safe[0]!.version_id, answer: "no_impression" as const }],
      };
      const batch = safe.map((d) => d.version_id);
      const card = drawReplacement(input, batch, safe[0]!.version_id);
      if (expectDraw) expect(bad.map((d) => d.version_id)).toContain(card?.version_id);
      else expect(card).toBeNull();
    }
  });
});
