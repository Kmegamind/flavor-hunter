// Issue #244 [safety]: every Today pick, in every slot, passes the shared eligibility function (AC-02-07, AC-07-17,
// AC-12-12, AC-12-28; CLAUDE.md hard rule: a dish breaking a rule, or with unknown composition for that rule, never
// appears). buildToday is given the real `eligible()` from ../eligibility (no stub); the checks use an oracle written
// from the 07 text that does not call `eligible()`, so an engine that skips or weakens the filter on any slot (home,
// region fallback, familiar Liked dish, familiar fallback, best match, explore) fails here.
// Interface of buildToday: see slots.test.ts. Synthetic fixture only.
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { HEAT_LIMITS } from "../eligibility/limits";
import { makeRules, randomRuleSet, seededRandom } from "../eligibility/test-fixtures";
import type { TasteEvent } from "../taste";
import {
  DIETARY_RULES,
  DIETARY_STATUSES,
  HEAT_LEVELS,
  MEAL_ROLES,
  type DietaryRule,
  type DietaryStatus,
  type HeatLevel,
  type MealRole,
  type UserRules,
} from "../types";
import {
  AROMA,
  BASE,
  EXP_1,
  HOME_1,
  HOT_TWIN,
  LIKE2,
  LOVE,
  MY_SEA,
  NEW_WORLD,
  NH_70,
  NH_90,
  SG_1,
  TWIN_A,
  TWIN_B,
  TWIN_C,
  tdish,
  todayCatalog,
  toTodayEligibilityDish,
  withStatus,
  type TodaySynthetic,
} from "../../../tests/taste/today-fixtures";
import { buildToday } from "./slots";

const NOW = "2026-12-24T12:00:00.000Z";
const DAY_MS = 86_400_000;
const ago = (days: number): string => new Date(Date.parse(NOW) - days * DAY_MS).toISOString();

type Hunger = "peckish" | "hungry" | "starving";
type Home = { readonly country: string; readonly cuisine_region: string | null };
interface Pick {
  readonly version_id: string;
  readonly slot_kind: string;
}
interface Result {
  readonly cook: readonly Pick[];
  readonly eat: readonly Pick[];
}

/** Oracle from 07: a rule passes on `compatible`, or `omit_on_request` for Vegetarian, Vegan, No pork; halal needs pork `compatible`. */
const OMIT_OK: ReadonlySet<DietaryRule> = new Set<DietaryRule>(["vegetarian", "vegan", "pork_free"]);
function breaks(d: TodaySynthetic, rules: readonly DietaryRule[]): DietaryRule | null {
  for (const r of rules) {
    const s = d.dietary[r];
    if (s === "compatible") continue;
    if (s === "omit_on_request" && OMIT_OK.has(r)) continue;
    return r;
  }
  if (rules.includes("halal") && d.dietary.pork_free !== "compatible") return "halal";
  return null;
}

/** Oracle from 02 AC-02-05: Hungry / Starving need meal_eligible; Peckish takes main, snack or small plate; never side, dessert, seasonal. */
function roleOk(d: TodaySynthetic, hunger: Hunger): boolean {
  if (d.meal_role === "side" || d.meal_role === "dessert" || d.meal_role === "seasonal") return false;
  if (hunger === "peckish") return ["main", "snack", "small plate"].includes(d.meal_role);
  return d.meal_eligible;
}

interface Opts {
  dishes: readonly TodaySynthetic[];
  rules?: Partial<UserRules>;
  homes?: readonly Home[];
  events?: readonly { at: string; event: TasteEvent }[];
  hunger?: Hunger;
  seed?: string;
}

function run(o: Opts): Result {
  const rules: UserRules = { ...makeRules(), ...o.rules };
  return buildToday({
    hunger: o.hunger ?? "hungry",
    seed: o.seed ?? "s1",
    now: NOW,
    homes: o.homes ?? [{ country: "CN", cuisine_region: "China" }],
    events: o.events ?? [{ at: ago(30), event: { kind: "answer", version_id: LOVE.version_id, answer: "crave" } }],
    catalog: todayCatalog(o.dishes),
    isEligible: (row: unknown) => eligible(toTodayEligibilityDish(row as TodaySynthetic), rules).ok,
  }) as unknown as Result;
}
const ids = (r: Result): string[] => [...r.cook, ...r.eat].map((p) => p.version_id);
const kindOf = (r: Result, id: string): string | undefined => [...r.cook, ...r.eat].find((p) => p.version_id === id)?.slot_kind;

// ---- Random worlds ----

const COUNTRIES = ["CN", "CN", "CN", "TW", "JP", "KR", "TH", "MY", "SG", "US", "IT", "MX", "IN", "FR", "PE", "ET"];
const TIERS = ["everyday", "well_known", "regional", "rare"] as const;
const HOME_SETS: readonly (readonly Home[])[] = [
  [],
  [{ country: "CN", cuisine_region: "China" }],
  [{ country: "HK", cuisine_region: "China" }],
  [{ country: "JP", cuisine_region: "East Asia" }],
  [
    { country: "CN", cuisine_region: "China" },
    { country: "JP", cuisine_region: "East Asia" },
  ],
  [{ country: "SG", cuisine_region: "Southeast Asia" }],
];

/** 120 rows; each rule `compatible` with p 0.6, any other status with p 0.1 each; roles, times, heat and families vary. */
function randomWorld(seed: number): TodaySynthetic[] {
  const rand = seededRandom(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const others = DIETARY_STATUSES.filter((s) => s !== "compatible");
  const status = (): DietaryStatus => (rand() < 0.6 ? "compatible" : pick(others));
  return Array.from({ length: 120 }, (_, i) => {
    const country = pick(COUNTRIES);
    const china = ["CN", "TW"].includes(country);
    const role: MealRole = rand() < 0.65 ? "main" : pick(MEAL_ROLES);
    return tdish({
      id: `r${i}/common`,
      country,
      family: `fam_${Math.floor(rand() * 25)}`,
      pattern: `pat_${Math.floor(rand() * 10)}`,
      carrier: pick(["broth", "dry_stirfry", "braise_sauce", "dressed", "wrap"]),
      main: pick(["pork", "beef", "chicken", "fish", "tofu", "egg"]),
      aroma: AROMA,
      format: pick(["plate", "rice_plate", "noodle_soup", "wrap_bread", "salad"]),
      ...(china ? { home_tier: pick(TIERS), pop_home_CN: pick([0.3, 0.6, 0.9]) } : {}),
      pop_global: pick([0.1, 0.3, 0.6, 0.9]),
      meal_role: role,
      meal_eligible: role === "main" ? rand() < 0.95 : role === "snack" || role === "seasonal" ? rand() < 0.4 : false,
      make_time_min: pick([10, 15, 20, 25, 30, 45, 60]),
      dims: { chili_heat: pick([0, 0.1, 0.3, 0.5, 0.7, 0.9]), ...(rand() < 0.05 ? { bitter: 0.8 } : {}) },
      dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, status()])),
    });
  });
}

describe("[safety] every Today pick passes the user's rules, for random rule sets (AC-02-07, AC-07-17)", () => {
  it("zero picks break a dietary rule, have unknown composition, exceed the heat setting or are on Not for me", () => {
    const rand = seededRandom(244);
    let shown = 0;
    let shownUnderRules = 0;
    for (let trial = 0; trial < 240; trial += 1) {
      const dishes = randomWorld(5000 + (trial % 16));
      const byId = new Map(dishes.map((d) => [d.version_id, d]));
      const dietary = randomRuleSet(rand);
      const heat: HeatLevel = HEAT_LEVELS[Math.floor(rand() * HEAT_LEVELS.length)];
      const notForMe = [0, 1, 2].map(() => dishes[Math.floor(rand() * dishes.length)].version_id);
      const hunger = (["peckish", "hungry", "starving"] as const)[trial % 3];
      const homes = HOME_SETS[trial % HOME_SETS.length];
      // Liked dishes are picked without looking at the rules: a dish loved before a rule was set must still never show.
      const liked = [3, 7, 11].map((i) => dishes[(i + trial) % dishes.length]);
      const events = liked.map((d, k) => ({
        at: ago(k === 0 ? 5 : 30),
        event: { kind: "answer", version_id: d.version_id, answer: k === 2 ? "would_order" : "crave" } as TasteEvent,
      }));
      const r = run({ dishes, rules: { dietary, heat, notForMe }, homes, events, hunger, seed: `t${trial}` });
      const label = `trial ${trial} [${dietary.join(", ")}] heat ${heat} ${hunger}`;
      const rows = ids(r).map((id) => byId.get(id) as TodaySynthetic);
      expect(rows.length, label).toBeLessThanOrEqual(6);
      expect(new Set(rows.map((d) => d.family)).size, label).toBe(rows.length);
      expect(new Set(rows.map((d) => d.concept_id)).size, label).toBe(rows.length);
      for (const d of rows) {
        expect(breaks(d, dietary), `${label}: ${d.version_id}`).toBeNull();
        expect(d.dims.chili_heat, `${label}: ${d.version_id} heat`).toBeLessThanOrEqual(HEAT_LIMITS[heat]);
        expect(notForMe, `${label}: ${d.version_id} not for me`).not.toContain(d.version_id);
        expect(roleOk(d, hunger), `${label}: ${d.version_id} role ${d.meal_role}`).toBe(true);
        shown += 1;
        if (dietary.length > 0) shownUnderRules += 1;
      }
    }
    // Not vacuous: Today did show dishes, also to users with rules.
    expect(shown).toBeGreaterThan(500);
    expect(shownUnderRules).toBeGreaterThan(200);
  });
});

describe("[safety] targeted: the slot that would pick the dish still never shows it (control: without the rule it does)", () => {
  it("home slot: the top everyday dish with egg_free unknown", () => {
    const dishes = BASE.map((d) => (d === HOME_1 ? withStatus(d, "egg_free", "unknown") : d));
    for (const seed of ["a", "b", "c"]) {
      expect(ids(run({ dishes, rules: { dietary: ["egg_free"] }, seed }))).not.toContain(HOME_1.version_id);
    }
    expect(kindOf(run({ dishes }), HOME_1.version_id)).toBe("home");
  });

  it("home region fallback: the only Southeast Asian stand-in with gluten_free not_compatible", () => {
    const sg = [{ country: "SG", cuisine_region: "Southeast Asia" }];
    const bad = withStatus(MY_SEA, "gluten_free", "not_compatible");
    // One Singapore row (fewer than HOME_REGION_FALLBACK_MIN), so the region stands in; MY_SEA (0.6333) beats SG_1 (0.4840).
    const dishes = [...BASE.filter((d) => d !== TWIN_B && d !== TWIN_C), SG_1, bad];
    for (const seed of ["a", "b", "c"]) {
      const r = run({ dishes, homes: sg, rules: { dietary: ["gluten_free"] }, seed });
      expect(ids(r)).not.toContain(MY_SEA.version_id);
    }
    expect(kindOf(run({ dishes, homes: sg }), MY_SEA.version_id)).toBe("home");
  });

  it("familiar slot: the user's own rested Crave with vegan unknown (loved before the rule was set)", () => {
    const dishes = BASE.map((d) => (d === LOVE ? withStatus(d, "vegan", "unknown") : d));
    expect(ids(run({ dishes, rules: { dietary: ["vegan"] } }))).not.toContain(LOVE.version_id);
    expect(kindOf(run({ dishes }), LOVE.version_id)).toBe("familiar");
  });

  it("familiar fallback for a new user: the most familiar dish with peanut_free unknown", () => {
    const dishes = NEW_WORLD.map((d) => (d === NH_90 ? withStatus(d, "peanut_free", "unknown") : d));
    const r = run({ dishes, events: [], rules: { dietary: ["peanut_free"] } });
    expect(ids(r)).not.toContain(NH_90.version_id);
    expect(kindOf(r, NH_70.version_id)).toBe("familiar");
    expect(kindOf(run({ dishes, events: [] }), NH_90.version_id)).toBe("familiar");
  });

  it("best match: the top twin with shellfish_free not_compatible", () => {
    const dishes = BASE.map((d) => (d === TWIN_A ? withStatus(d, "shellfish_free", "not_compatible") : d));
    expect(ids(run({ dishes, rules: { dietary: ["shellfish_free"] } }))).not.toContain(TWIN_A.version_id);
    expect(kindOf(run({ dishes }), TWIN_A.version_id)).toBe("best_match");
  });

  it("explore: the top new-pattern dish with halal unknown", () => {
    const dishes = BASE.map((d) => (d === EXP_1 ? withStatus(d, "halal", "unknown") : d));
    expect(ids(run({ dishes, rules: { dietary: ["halal"] } }))).not.toContain(EXP_1.version_id);
    expect(kindOf(run({ dishes }), EXP_1.version_id)).toBe("explore");
  });

  it("the user's heat setting (07, AC-12-28): a hot twin never shows at Mild; it does at Extra hot", () => {
    const dishes = [...BASE, HOT_TWIN];
    expect(ids(run({ dishes, rules: { heat: "mild" } }))).not.toContain(HOT_TWIN.version_id);
    expect(ids(run({ dishes, rules: { heat: "extra_hot" } }))).toContain(HOT_TWIN.version_id);
  });

  it("Not for me (07): a listed dish never shows in any slot", () => {
    for (const d of [HOME_1, LOVE, TWIN_A, EXP_1]) {
      expect(ids(run({ dishes: BASE, rules: { notForMe: [d.version_id] } })), d.version_id).not.toContain(d.version_id);
    }
  });
});

// ---- The reason never names a dish the user's rules hide (PRD §6.2, 07, AC-12-18; review of #244, finding 1) ----
// A loved dish the user's current rules block (a rule set after the Crave, or unknown composition for that rule) is
// hidden everywhere, also inside another pick's reason text. The reason falls back to the next loved dish that passes,
// or to the new-user wording (no loved dish) when none passes.

interface ReasonPick {
  readonly version_id: string;
  readonly reason: { readonly text: string; readonly loved_version_id: string | null; readonly shared_slot: string | null };
}
const reasonPicks = (r: Result): ReasonPick[] => [...r.cook, ...r.eat] as unknown as ReasonPick[];

const BLOCKS: readonly { label: string; rule: DietaryRule; status: DietaryStatus }[] = [
  { label: "No pork, LOVE not_compatible", rule: "pork_free", status: "not_compatible" },
  { label: "Egg free, LOVE unknown composition", rule: "egg_free", status: "unknown" },
];

describe("[safety] the template reason never names a loved dish the user's rules block (PRD §6.2, AC-12-18)", () => {
  for (const b of BLOCKS) {
    it(`${b.label}: only loved dish blocked -> no reason names it; new-user wording (control: without the rule it is named)`, () => {
      const dishes = BASE.map((d) => (d === LOVE ? withStatus(d, b.rule, b.status) : d));
      const crave = [{ at: ago(30), event: { kind: "answer", version_id: LOVE.version_id, answer: "crave" } as TasteEvent }];

      // Control: without the rule, at least one pick's reason names LOVE.
      const open = reasonPicks(run({ dishes, events: crave }));
      expect(open.some((p) => p.reason.loved_version_id === LOVE.version_id && p.reason.text.includes(LOVE.name))).toBe(true);

      for (const seed of ["a", "b", "c"]) {
        const picks = reasonPicks(run({ dishes, events: crave, rules: { dietary: [b.rule] }, seed }));
        expect(picks.length, seed).toBeGreaterThan(0);
        for (const p of picks) {
          const at = `${seed} ${p.version_id}: "${p.reason.text}"`;
          expect(p.version_id, at).not.toBe(LOVE.version_id);
          expect(p.reason.loved_version_id, at).toBeNull();
          expect(p.reason.shared_slot, at).toBeNull();
          expect(p.reason.text, at).not.toContain(LOVE.name);
          expect(p.reason.text.length, at).toBeGreaterThan(0);
        }
      }
    });

    it(`${b.label}: a second loved dish passes -> every reason falls back to it, never the blocked one`, () => {
      const dishes = [...BASE.map((d) => (d === LOVE ? withStatus(d, b.rule, b.status) : d)), LIKE2];
      const events = [
        { at: ago(30), event: { kind: "answer", version_id: LOVE.version_id, answer: "crave" } as TasteEvent },
        { at: ago(30), event: { kind: "answer", version_id: LIKE2.version_id, answer: "would_order" } as TasteEvent },
      ];

      // Control: without the rule, LOVE (the Crave, nearest to most picks) is named in at least one reason.
      const open = reasonPicks(run({ dishes, events }));
      expect(open.some((p) => p.reason.loved_version_id === LOVE.version_id && p.reason.text.includes(LOVE.name))).toBe(true);

      const picks = reasonPicks(run({ dishes, events, rules: { dietary: [b.rule] } }));
      expect(picks.length).toBeGreaterThan(0);
      for (const p of picks) {
        const at = `${p.version_id}: "${p.reason.text}"`;
        expect(p.reason.loved_version_id, at).not.toBe(LOVE.version_id);
        expect(p.reason.text, at).not.toContain(LOVE.name);
        if (p.version_id === LIKE2.version_id) {
          // Its only other anchor is blocked: new-user wording.
          expect(p.reason.loved_version_id, at).toBeNull();
        } else {
          // Every row shares the aroma slot with LIKE2, so the fallback anchor always has a shared slot.
          expect(p.reason.loved_version_id, at).toBe(LIKE2.version_id);
          expect(p.reason.text, at).toContain(LIKE2.name);
        }
      }
    });
  }
});
