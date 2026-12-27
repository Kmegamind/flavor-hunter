/**
 * Issue #253: the Taste profile section's data on the server (docs/features/05-my-taste.md AC-05-01, AC-05-03,
 * AC-05-28, AC-05-29; 12 AC-12-03, AC-12-19, AC-12-20; DESIGN 6.8 row 2; CLAUDE.md hard rule "dietary safety is tested
 * on every surface").
 *
 * The tags are the engine's (src/engine/taste/tags, issue #245) over the profile replayed from the user's rows
 * (AC-12-08), with the hidden tags of `user_hidden_tags` applied (AC-12-20), and the dietary floor from the ONE shared
 * eligibility entry point (getEligibleDishes, 07): a dish that breaks one of the user's rules, or whose composition is
 * unknown for one of them, still counts as tag evidence but is never shown as an example, and a tag with no showable
 * example is hidden (AC-12-19, owner decision 2026-12-24). With no tag, the section lists the starting dishes (the
 * onboarding favourites and any Crave answers, DESIGN 6.8 row 2, AC-01-21), again only eligible ones.
 *
 * Interface these tests pin (src/server/my-taste/taste-profile.ts):
 *
 *   loadTasteProfile(deps: TasteProfileDeps, userId: string): Promise<TasteProfileView>
 *   TasteProfileDeps = {
 *     tasteRows(userId): Promise<TasteRows>                 the same reader Swipe and Today replay (supabaseTasteRows)
 *     hiddenTagIds(userId): Promise<readonly string[]>      live `user_hidden_tags.tag_id` rows
 *     eligibility: EligibilityDeps                           getEligibleDishes; its catalog() is the catalog snapshot
 *     places(): Promise<PlaceIndex>
 *   }
 *   TasteProfileView = {
 *     tags: { tagId, name, examples: { dishId, name, crave: boolean }[] }[]     at most 5, engine order
 *     startingDishes: { dishId, name, place: { name, flag }, tileHue }[]       always sent (round 3, design review
 *                                                                              blocking 2): the client shows them when no
 *                                                                              tag is left after "Not right"
 *   }
 *
 * The module is imported dynamically so the fixture checks below (which use only the engine) run on their own and
 * prove the fixtures produce the tags the other tests expect.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { createProfile, replay } from "../../engine/taste";
import { tagsFor } from "../../engine/taste/tags";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type DietaryRule, type UserRules } from "../../engine/types";
import {
  NO_ROWS,
  SPARE_COUNTRIES,
  dishRow,
  snapshotFromRows,
  swipeRow,
  type RowArgs,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import { placeIndex } from "../places/places";
import { engineCatalog, tasteEvents } from "../taste/taste-input";

const USER = "user-tp-1";
const T = (day: number) => `2026-11-${String(day).padStart(2, "0")}T12:00:00.000Z`;

// Four mains sharing one pattern and carrier (so a tag forms from 3+ of them), each a different concept, country,
// format and main. TP-1 has unknown vegetarian composition; TP-2 is very hot.
const TAGGED: RowArgs[] = [
  { id: "FHT-TP-0/common", country: SPARE_COUNTRIES[0]!, format: "noodle_soup", main: "pork", pattern: "sour_spicy", carrier: "broth" },
  {
    id: "FHT-TP-1/common",
    country: SPARE_COUNTRIES[1]!,
    format: "soup_stew_bowl",
    main: "beef",
    pattern: "sour_spicy",
    carrier: "broth",
    dietary: { vegetarian: "unknown" },
  },
  {
    id: "FHT-TP-2/common",
    country: SPARE_COUNTRIES[2]!,
    format: "rice_plate",
    main: "fish",
    pattern: "sour_spicy",
    carrier: "broth",
    dims: { chili_heat: 0.95 },
  },
  { id: "FHT-TP-3/common", country: SPARE_COUNTRIES[3]!, format: "porridge", main: "vegetable", pattern: "sour_spicy", carrier: "broth" },
];
// Three favourites with nothing in common (patterns, carriers, sources), so no tag qualifies; FS-1 has unknown
// vegetarian composition.
const SPREAD: RowArgs[] = [
  { id: "FHT-FS-0/common", country: SPARE_COUNTRIES[4]!, format: "wrap_bread", main: "lamb_goat", pattern: "sweet_salty", carrier: "plain", sources: { nutty: 0.8 } },
  {
    id: "FHT-FS-1/common",
    country: SPARE_COUNTRIES[5]!,
    format: "dumpling_bun",
    main: "poultry",
    pattern: "herb_fresh",
    carrier: "fried_dry",
    sources: { caramel: 0.8 },
    dietary: { vegetarian: "unknown" },
  },
  { id: "FHT-FS-2/common", country: SPARE_COUNTRIES[6]!, format: "salad", main: "legume", pattern: "warm_spiced", carrier: "cold_dressed", sources: { cheesy: 0.8 } },
];
const SNAPSHOT: CatalogSnapshot = snapshotFromRows([...TAGGED, ...SPREAD].map(dishRow));
const [TP0, TP1, TP2, TP3] = TAGGED.map((d) => d.id) as [string, string, string, string];
const [FS0, FS1, FS2] = SPREAD.map((d) => d.id) as [string, string, string];
const nameOf = (id: string) => `Synthetic ${id}`;

const NO_RULES: UserRules = { dietary: [], heat: "extra_hot", numbing: "bring_the_tingle", skipTerms: [], notForMe: [] };
const VEGETARIAN_MILD: UserRules = { ...NO_RULES, dietary: ["vegetarian"], heat: "mild" };

const PLACES = placeIndex(
  SPARE_COUNTRIES.slice(0, 7).map((iso2) => ({ iso2, display_name: `Place ${iso2}`, flag_emoji: null, alt_names: [] })),
);

function deps(rows: TasteRows, rules: UserRules = NO_RULES, hidden: readonly string[] = [], snapshot: CatalogSnapshot = SNAPSHOT) {
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshot,
    events: { lastEvent: async () => null, insert: async () => {} },
    warn: () => {},
  };
  return {
    tasteRows: async () => rows,
    hiddenTagIds: async () => hidden,
    eligibility,
    places: async () => PLACES,
  };
}

const crave = (ids: readonly string[]): TasteRows => ({
  ...NO_ROWS,
  swipeActions: ids.map((id, i) => swipeRow(id, "crave", T(i + 1))),
});
const favourites = (ids: readonly string[]): TasteRows => ({
  ...NO_ROWS,
  favourites: ids.map((dish_id, i) => ({ dish_id, created_at: T(i + 1) })),
});

/** The engine alone, everything eligible: what tags the fixture rows give (fixture check, no module under test). */
function engineTags(rows: TasteRows) {
  const catalog = engineCatalog(SNAPSHOT).rows;
  const p = replay(createProfile({ home_countries: [] }), tasteEvents(rows, SNAPSHOT).map((e) => e.event), catalog);
  return tagsFor(p, catalog, { isEligible: () => true });
}

const load = async (d: ReturnType<typeof deps>) => (await import("./taste-profile")).loadTasteProfile(d, USER);

describe("fixture checks (engine only)", () => {
  it("four Crave answers sharing a pattern and carrier give at least one tag", () => {
    expect(engineTags(crave([TP0, TP1, TP2, TP3])).length).toBeGreaterThan(0);
  });
  it("two of them alone give no tag (fewer than TAG_MIN_EVIDENCE dishes)", () => {
    expect(engineTags(crave([TP0, TP3]))).toEqual([]);
  });
  it("the three spread favourites give no tag", () => {
    expect(engineTags(favourites([FS0, FS1, FS2]))).toEqual([]);
  });
});

describe("loadTasteProfile: tags (AC-05-28, AC-12-19)", () => {
  it("shows the engine's tags, at most 5, each with 2-3 example dishes the user answered, named from the catalog", async () => {
    const view = await load(deps(crave([TP0, TP1, TP2, TP3])));
    expect(view.tags.length).toBeGreaterThan(0);
    expect(view.tags.length).toBeLessThanOrEqual(5);
    expect(view.tags.map((t) => t.tagId)).toEqual(engineTags(crave([TP0, TP1, TP2, TP3])).map((t) => t.tag_id));
    for (const tag of view.tags) {
      expect(tag.name).toBeTruthy();
      expect(tag.examples.length).toBeGreaterThanOrEqual(2);
      expect(tag.examples.length).toBeLessThanOrEqual(3);
      for (const ex of tag.examples) {
        expect([TP0, TP1, TP2, TP3]).toContain(ex.dishId);
        expect(ex.name).toBe(nameOf(ex.dishId));
        expect(ex.crave).toBe(true);
      }
    }
  });

  it("lists Crave examples before Would order ones", async () => {
    const rows: TasteRows = {
      ...NO_ROWS,
      swipeActions: [
        swipeRow(TP0, "would_order", T(1)),
        swipeRow(TP3, "would_order", T(2)),
        swipeRow(TP1, "crave", T(3)),
        swipeRow(TP2, "crave", T(4)),
      ],
    };
    const view = await load(deps(rows));
    expect(view.tags.length).toBeGreaterThan(0);
    for (const tag of view.tags) {
      const flags = tag.examples.map((e) => e.crave);
      expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)));
    }
  });

  it("a tag the user hid (live user_hidden_tags row) does not show; the others do (AC-12-20)", async () => {
    const shown = (await load(deps(crave([TP0, TP1, TP2, TP3])))).tags.map((t) => t.tagId);
    const hiddenId = shown[0]!;
    const view = await load(deps(crave([TP0, TP1, TP2, TP3]), NO_RULES, [hiddenId]));
    expect(view.tags.map((t) => t.tagId)).not.toContain(hiddenId);
  });
});

describe("loadTasteProfile: dietary safety on the Taste profile (AC-12-19, 07, CLAUDE.md hard rule) [safety]", () => {
  it("a dish with unknown composition for the user's rule, or above their heat, is never an example", async () => {
    const view = await load(deps(crave([TP0, TP1, TP2, TP3]), VEGETARIAN_MILD));
    const examples = view.tags.flatMap((t) => t.examples.map((e) => e.dishId));
    expect(examples).not.toContain(TP1);
    expect(examples).not.toContain(TP2);
    const json = JSON.stringify(view);
    expect(json).not.toContain(TP1);
    expect(json).not.toContain(TP2);
  });

  it("a blocked dish still counts as tag evidence: three answers, one blocked, still give the tag with two examples", async () => {
    // Control (fixture check above): TP0 and TP3 alone give no tag. With TP1 (unknown for vegetarian) answered too,
    // the tag has 3 evidence dishes and shows, with only TP0 and TP3 as examples.
    const view = await load(deps(crave([TP0, TP1, TP3]), { ...NO_RULES, dietary: ["vegetarian"] }));
    expect(view.tags.length).toBeGreaterThan(0);
    for (const tag of view.tags) expect(tag.examples.map((e) => e.dishId).sort()).toEqual([TP0, TP3].sort());
  });

  it("a tag whose evidence is all blocked but one is hidden (no showable examples), and nothing blocked shows", async () => {
    const vegetarianAndMild = VEGETARIAN_MILD;
    const view = await load(deps(crave([TP0, TP1, TP2]), vegetarianAndMild));
    expect(view.tags).toEqual([]);
    const json = JSON.stringify(view);
    expect(json).not.toContain(TP1);
    expect(json).not.toContain(TP2);
  });
});

describe("loadTasteProfile: starting dishes fallback (AC-05-28, DESIGN 6.8 row 2)", () => {
  it("with no tag, lists the starting dishes: the onboarding favourites and any Crave answers, with name and place", async () => {
    const rows: TasteRows = { ...favourites([FS0, FS2]), swipeActions: [swipeRow(TP0, "crave", T(5))] };
    const view = await load(deps(rows));
    expect(view.tags).toEqual([]);
    expect(view.startingDishes.map((d) => d.dishId).sort()).toEqual([FS0, FS2, TP0].sort());
    for (const d of view.startingDishes) {
      // Data-source rule (CLAUDE.md spec rule 4): every field the row reads is set.
      expect(d.name).toBe(nameOf(d.dishId));
      expect(d.place.name).toMatch(/^Place /);
      expect(typeof d.tileHue).toBe("number");
    }
  });

  it("a Would order or Wouldn't order answer is not a starting dish", async () => {
    const rows: TasteRows = {
      ...favourites([FS0]),
      swipeActions: [swipeRow(TP0, "would_order", T(5)), swipeRow(TP3, "wouldnt_order", T(6))],
    };
    const view = await load(deps(rows));
    expect(view.startingDishes.map((d) => d.dishId)).toEqual([FS0]);
  });

  it("a starting dish that breaks a rule or has unknown composition for it never shows [safety]", async () => {
    // Both kinds (safety review minor 1): FS1 is unknown for vegetarian, FS2 plainly breaks it; FS0 is compatible.
    const snapshot = perRuleSnapshot("vegetarian");
    const view = await load(deps(favourites([FS0, FS1, FS2]), { ...NO_RULES, dietary: ["vegetarian"] }, [], snapshot));
    expect(view.startingDishes.map((d) => d.dishId)).toEqual([FS0]);
    const json = JSON.stringify(view);
    expect(json).not.toContain(FS1);
    expect(json).not.toContain(FS2);
  });

  it("a new user with no answers gets no tags and no starting dishes", async () => {
    expect(await load(deps(NO_ROWS))).toEqual({ tags: [], startingDishes: [] });
  });
});

describe("loadTasteProfile: no layer-1 value leaves the server (AC-05-29, AC-12-03, issue #253 tests)", () => {
  it("the view has no dimension key, score, band, sweet spot, slot statistic or fractional number", async () => {
    const view = await load(deps(crave([TP0, TP1, TP2, TP3])));
    const banned = new Set<string>([
      ...FLAVOUR_DIMENSIONS,
      "sweetSpot",
      "sweet_spot",
      "band",
      "bands",
      "score",
      "scores",
      "ceilings",
      "anchors",
      "answers",
      "n_evidence",
      "C",
    ]);
    const walk = (x: unknown, path: string): void => {
      if (typeof x === "number") expect(Number.isInteger(x), `${path} is a fraction`).toBe(true);
      else if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}[${i}]`));
      else if (x && typeof x === "object")
        for (const [k, v] of Object.entries(x)) {
          expect(banned.has(k), `${path}.${k} is a model field`).toBe(false);
          walk(v, `${path}.${k}`);
        }
    };
    walk(view, "view");
  });
});

/**
 * Round 3, safety review minor 1 (CLAUDE.md hard rule: a dish that breaks a rule OR has unknown composition for it
 * never appears): per rule, TP1 and FS2 plainly break it (`not_compatible`), TP2 and FS1 are `unknown` for it, and
 * TP0, TP3, FS0 are compatible. No heat limit applies (extra_hot), so only the dietary rule can refuse a dish.
 */
function perRuleSnapshot(rule: DietaryRule): CatalogSnapshot {
  const status: Record<string, "not_compatible" | "unknown"> = { [TP1]: "not_compatible", [TP2]: "unknown", [FS2]: "not_compatible", [FS1]: "unknown" };
  return snapshotFromRows(
    [...TAGGED, ...SPREAD].map((d) =>
      dishRow({ ...d, dims: undefined, dietary: status[d.id] ? { [rule]: status[d.id] } : {} }),
    ),
  );
}

describe("loadTasteProfile: every dietary rule, broken or unknown (round 3, safety minor 1) [safety]", () => {
  it.each(DIETARY_RULES)("%s: tag examples never include a dish that breaks the rule or is unknown for it", async (rule) => {
    const snapshot = perRuleSnapshot(rule);
    const view = await load(deps(crave([TP0, TP1, TP2, TP3]), { ...NO_RULES, dietary: [rule] }, [], snapshot));
    // Both refused dishes still count as evidence, so the tag shows with the two compatible examples only.
    expect(view.tags.length).toBeGreaterThan(0);
    for (const tag of view.tags) expect(tag.examples.map((e) => e.dishId).sort()).toEqual([TP0, TP3].sort());
    const json = JSON.stringify(view);
    expect(json).not.toContain(TP1);
    expect(json).not.toContain(TP2);
  });

  it.each(DIETARY_RULES)("%s: starting dishes never include a dish that breaks the rule or is unknown for it", async (rule) => {
    const snapshot = perRuleSnapshot(rule);
    const view = await load(deps(favourites([FS0, FS1, FS2]), { ...NO_RULES, dietary: [rule] }, [], snapshot));
    expect(view.startingDishes.map((d) => d.dishId)).toEqual([FS0]);
    const json = JSON.stringify(view);
    expect(json).not.toContain(FS1);
    expect(json).not.toContain(FS2);
  });
});

/**
 * Round 3, design review blocking 2 (AC-05-28, AC-05-03; DESIGN 6.8 row 2): the server always sends the starting
 * dishes (still only eligible ones), so when "Not right" hides the last visible tag the client can show them, and a
 * reload (all tags hidden) shows the same starting dishes.
 */
describe("loadTasteProfile: starting dishes are always sent (round 3, design blocking 2)", () => {
  const rows: TasteRows = { ...crave([TP0, TP1, TP2, TP3]), favourites: [{ dish_id: FS0, created_at: T(1) }] };

  it("with tags, the view still carries the starting dishes: the favourites, then the Crave answers", async () => {
    const view = await load(deps(rows));
    expect(view.tags.length).toBeGreaterThan(0);
    expect(view.startingDishes.map((d) => d.dishId)).toEqual([FS0, TP0, TP1, TP2, TP3]);
  });

  it("with tags, starting dishes are still only eligible ones [safety]", async () => {
    const view = await load(deps(rows, { ...NO_RULES, dietary: ["vegetarian"] }, [], perRuleSnapshot("vegetarian")));
    expect(view.tags.length).toBeGreaterThan(0);
    expect(view.startingDishes.map((d) => d.dishId)).toEqual([FS0, TP0, TP3]);
  });

  it("after every tag is hidden, a reload lists the same starting dishes as the view before the hide (AC-05-03)", async () => {
    const before = await load(deps(rows));
    // Hide tags until none is left (hiding one can let a lower-ranked tag in).
    const hidden: string[] = [];
    let after = before;
    for (let i = 0; i < 20 && after.tags.length > 0; i++) {
      hidden.push(...after.tags.map((t) => t.tagId));
      after = await load(deps(rows, NO_RULES, hidden));
    }
    expect(after.tags).toEqual([]);
    expect(after.startingDishes).toEqual(before.startingDishes);
  });
});
