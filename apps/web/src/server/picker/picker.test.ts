/**
 * Issue #282: the shared picker behind the reason chips "Has something I don't eat" (ingredient picker) and "Not the
 * version I know" (version picker). Pure halves here; the writes against the local stack are in
 * apps/web/tests/db/picker.test.ts.
 *
 * Specs: docs/features/12-taste-model.md AC-12-05, AC-12-24, AC-12-30; 07-dietary-safety.md AC-07-12, AC-07-17,
 * AC-07-26; 02-today.md AC-02-36; 04-feedback.md AC-04-07. Owner decisions (2026-12-25, issue #282 brief): the
 * ingredient picker lists that dish's `dish_ingredients`; the version picker lists only versions that pass the user's
 * rules.
 *
 * Interface these tests expect from src/server/picker/picker.ts (proposed by the test writer; a rename goes through
 * a test change request):
 *   - `ingredientOptions(rows)`: the picker rows of one dish from its `public.dish_ingredients` rows: one option per
 *     distinct skip term, in tier order (base, body, accent) then position; `term` is the value written to
 *     `user_skip_terms` (normalised as that table requires); `optional` is `is_optional`.
 *   - `versionOptions(eligible, shownVersionId)`: the other versions of the shown dish's concept among the dishes the
 *     shared eligibility function returned for this user (AC-07-17), so a version that breaks a rule, has unknown
 *     composition or is relabel_pending can never be listed (AC-12-30).
 * Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { dishRow, mains, snapshotFromRows, type RowArgs } from "../../../tests/taste/route-fixtures";
import { makeRules } from "../../engine/eligibility/test-fixtures";
import { findTerms, LEXICON, matchesSkip, norm, skipGroup } from "../../engine/lexicon/lexicon";
import type { UserRules } from "../../engine/types";
import type { DishRow } from "../catalog/snapshot";
import { getEligibleDishes, type EligibilityDeps, type EligibilitySurface } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import { pickIngredientResponse, pickVersionResponse, undoVersionResponse } from "./http";
import { ingredientOptions, pickIngredient, versionOptions, type DishIngredientRow, type PickerDeps } from "./picker";

const USER = "11111111-1111-4111-8111-111111111111";

interface GrammarItem {
  readonly ingredient: string;
  readonly prominence?: number;
  readonly optional?: boolean;
}
interface Grammar {
  readonly base?: readonly GrammarItem[];
  readonly body?: readonly GrammarItem[];
  readonly accent?: readonly GrammarItem[];
}

/** A synthetic dish with its own flavour grammar (the source of `dish_ingredients`, pipeline marts/dish_ingredients.sql). */
function dishWith(id: string, grammar: Grammar, extra: Partial<RowArgs> = {}): DishRow {
  const row = dishRow({ id, country: "FR", format: "noodle_soup", main: "beef", ...extra });
  const g = (items: readonly GrammarItem[] = []) =>
    items.map((i) => ({ ingredient: i.ingredient, prominence: i.prominence ?? 0.6, drives: [], ...(i.optional ? { optional: true } : {}) }));
  return { ...row, flavour_grammar: { base: g(grammar.base), body: g(grammar.body), accent: g(grammar.accent) } } as DishRow;
}

/** The `dish_ingredients` rows of a dish, as the pipeline builds them (one per grammar item; `ingredient_norm` = norm). */
function ingredientRows(d: DishRow): DishIngredientRow[] {
  const grammar = d.flavour_grammar as unknown as Record<"base" | "body" | "accent", { ingredient: string; prominence: number; optional?: boolean }[]>;
  return (["base", "body", "accent"] as const).flatMap((tier) =>
    (grammar[tier] ?? []).map((item, i) => ({
      dish_id: d.dish_id,
      tier,
      position: i + 1,
      ingredient: item.ingredient,
      ingredient_norm: norm(item.ingredient),
      prominence: item.prominence,
      drives: [],
      is_optional: item.optional === true,
    })),
  );
}

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return { rows, lastEvent: async () => null, insert: async (r) => void rows.push(r) };
}

/** The real shared eligibility entry point (AC-07-17) over a synthetic catalog; only the stores are in memory. */
function eligibleFor(dishes: readonly DishRow[], rules: UserRules, surface: EligibilitySurface = "today") {
  const catalog = snapshotFromRows(dishes);
  const deps: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => catalog,
    events: memoryEvents(),
    warn: () => {},
  };
  return getEligibleDishes(USER, surface, deps);
}
const idsOf = (r: Awaited<ReturnType<typeof eligibleFor>>) => r.dishes.map((d) => d.dish.dishId);

// ------------------------------------------------------------------------------------------- ingredient picker

describe("the ingredient picker lists that dish's dish_ingredients (AC-12-05, AC-04-07)", () => {
  const dish = dishWith("noodles/common", {
    base: [{ ingredient: "Beef Broth" }],
    body: [{ ingredient: "rice noodles" }, { ingredient: "beef" }],
    accent: [{ ingredient: "Fresh  cilantro" }, { ingredient: "lime", optional: true }],
  });

  it("one option per ingredient, in tier then position order, with the ingredient as the user reads it", () => {
    const options = ingredientOptions(ingredientRows(dish));
    expect(options.map((o) => o.ingredient)).toEqual(["Beef Broth", "rice noodles", "beef", "Fresh  cilantro", "lime"]);
    expect(options.map((o) => o.optional)).toEqual([false, false, false, false, true]);
  });

  it("every term is stored the way user_skip_terms requires: trimmed, lower case, single spaces, 1 to 60 characters", () => {
    for (const o of ingredientOptions(ingredientRows(dish))) {
      expect(o.term, o.ingredient).toBe(o.term.trim().toLowerCase().replace(/\s+/g, " "));
      expect(o.term.length, o.ingredient).toBeGreaterThanOrEqual(1);
      expect(o.term.length, o.ingredient).toBeLessThanOrEqual(60);
    }
  });

  it("an ingredient listed twice in the dish (two tiers) is offered once", () => {
    const twice = dishWith("twice/common", { base: [{ ingredient: "garlic" }], accent: [{ ingredient: "Garlic" }] });
    expect(ingredientOptions(ingredientRows(twice)).map((o) => o.term)).toEqual(["garlic"]);
  });

  it("a dish with no dish_ingredients rows offers no option", () => {
    expect(ingredientOptions([])).toEqual([]);
  });
});

describe("[safety] a picked ingredient, once a skip term, excludes the dish and every dish with it on Today and Swipe (AC-07-26, AC-07-12, AC-07-17)", () => {
  const picked = dishWith("pho/common", { body: [{ ingredient: "rice noodles" }], accent: [{ ingredient: "Cilantro" }] });
  // Other dishes with the same ingredient: in another tier, with other words around it, and under its listed synonym.
  const sameInBody = dishWith("salsa/common", { body: [{ ingredient: "cilantro" }, { ingredient: "tomato" }] }, { country: "MX", format: "salad", main: "vegetable" });
  const synonym = dishWith("chutney/common", { body: [{ ingredient: "coriander leaf" }] }, { country: "IN", format: "rice_plate", main: "legume" });
  const optional = dishWith("tacos/common", { body: [{ ingredient: "pork" }], accent: [{ ingredient: "cilantro", optional: true }] }, { country: "US", format: "wrap_bread", main: "pork" });
  const without = mains("M", 4, 0);
  const dishes = [picked, sameInBody, synonym, optional, ...without];

  const cilantroTerm = () => {
    const option = ingredientOptions(ingredientRows(picked)).find((o) => /cilantro/i.test(o.ingredient));
    expect(option, "the picker offers the dish's cilantro").toBeTruthy();
    return option!.term;
  };

  it.each(["today", "swap", "swipe", "eat_this", "home_fallback"] as const)(
    "%s: the picked dish and every other dish with a non-optional cilantro are gone; the rest stay",
    async (surface) => {
      const before = idsOf(await eligibleFor(dishes, makeRules(), surface));
      expect(before).toContain(picked.dish_id);

      const after = idsOf(await eligibleFor(dishes, { ...makeRules(), skipTerms: [cilantroTerm()] }, surface));
      for (const gone of [picked, sameInBody, synonym]) expect(after, gone.dish_id).not.toContain(gone.dish_id);
      for (const kept of without) expect(after).toContain(kept.dish_id);
    },
  );

  it("a dish where the ingredient is optional stays with the note Skip the cilantro. (AC-07-12, AC-02-36)", async () => {
    const r = await eligibleFor(dishes, { ...makeRules(), skipTerms: [cilantroTerm()] });
    const tacos = r.dishById.get(optional.dish_id);
    expect(tacos, "the optional-cilantro dish stays eligible").toBeTruthy();
    expect(tacos!.notes.map((n) => n.text)).toContain("Skip the cilantro.");
  });

  it("for every non-optional ingredient of every dish, its picked term alone makes that dish ineligible", async () => {
    const varied = [
      dishWith("v1/common", { base: [{ ingredient: "Fish Sauce" }], body: [{ ingredient: "Thai basil" }] }),
      dishWith("v2/common", { body: [{ ingredient: "spring onion (scallion)" }, { ingredient: "Sichuan peppercorn" }] }, { country: "CN" }),
      dishWith("v3/common", { body: [{ ingredient: "cr\u00e8me fra\u00eeche" }], accent: [{ ingredient: "chives & dill" }] }, { country: "DE" }),
      dishWith("v4/common", { base: [{ ingredient: "peanut butter" }], body: [{ ingredient: "chicken thigh" }] }, { country: "TH" }),
    ];
    for (const d of varied) {
      for (const o of ingredientOptions(ingredientRows(d))) {
        if (o.optional) continue;
        const ids = idsOf(await eligibleFor(varied, { ...makeRules(), skipTerms: [o.term] }));
        expect(ids, `${d.dish_id}: picking "${o.ingredient}" (term "${o.term}")`).not.toContain(d.dish_id);
      }
    }
  });

  // Q3 (coordinator default 2026-12-26, .agent-handoff/282/owner-answers.md): an ingredient whose name holds a term of
  // a skip-synonym group (data/seed/ingredient_lexicon.json `skip_synonyms`, read through the same lexicon module the
  // skip-term matching uses, AC-07-12) is stored as that group's term, so "Fresh cilantro" skips cilantro everywhere,
  // not only the words "fresh cilantro". With no group, the normalised phrase is stored as is.
  it("[Q3] a modified name in a skip-synonym group (Fresh cilantro, chopped spring onion) is stored as the group's term", async () => {
    const fresh = dishWith("banh_mi/common", { body: [{ ingredient: "Fresh cilantro" }, { ingredient: "chopped spring onion" }] }, { country: "VN" });
    const terms = ingredientOptions(ingredientRows(fresh)).map((o) => o.term);
    expect(terms).toEqual(["cilantro", "scallion"]);
    const after = idsOf(await eligibleFor(dishes, { ...makeRules(), skipTerms: [terms[0]!] }));
    for (const gone of [picked, sameInBody, synonym]) expect(after, gone.dish_id).not.toContain(gone.dish_id);
  });

  it.each(["today", "swap", "swipe", "eat_this", "home_fallback"] as const)(
    "[Q3, safety] %s: picking fresh cilantro excludes a dish whose ingredient row says coriander leaves (the lexicon groups them, AC-07-12)",
    async (surface) => {
      const freshDish = dishWith("banh_mi/common", { body: [{ ingredient: "pork" }, { ingredient: "fresh cilantro" }] }, { country: "VN", main: "pork" });
      const coriander = dishWith(
        "aloo/common",
        { body: [{ ingredient: "coriander leaves" }, { ingredient: "potato" }] },
        { country: "IN", format: "rice_plate", main: "vegetable" },
      );
      // The lexicon really groups them, and the bare phrase would not match: storing "fresh cilantro" as is would leave
      // the coriander-leaves dish on screen.
      expect(skipGroup("cilantro")).toContain("coriander leaves");
      expect(matchesSkip("coriander leaves", "fresh cilantro")).toBe(false);

      const option = ingredientOptions(ingredientRows(freshDish)).find((o) => o.ingredient === "fresh cilantro");
      expect(option, "the picker offers the dish's fresh cilantro").toBeTruthy();
      expect(option!.term).toBe("cilantro");

      const all = [freshDish, coriander, ...without];
      const before = idsOf(await eligibleFor(all, makeRules(), surface));
      expect(before).toEqual(expect.arrayContaining([freshDish.dish_id, coriander.dish_id]));
      const after = idsOf(await eligibleFor(all, { ...makeRules(), skipTerms: [option!.term] }, surface));
      for (const gone of [freshDish, coriander]) expect(after, gone.dish_id).not.toContain(gone.dish_id);
      for (const kept of without) expect(after).toContain(kept.dish_id);
    },
  );

  it("[Q3] an ingredient with no lexicon group is stored as its normalised phrase, never dropped", () => {
    const plain = dishWith("plain/common", {
      base: [{ ingredient: "Fish Sauce" }],
      body: [{ ingredient: "Thai  basil" }, { ingredient: "cr\u00e8me fra\u00eeche" }],
      accent: [{ ingredient: "chives & dill" }],
    });
    const rows = ingredientRows(plain);
    const groupTerms = Object.entries(LEXICON.skip_synonyms).flatMap(([canonical, synonyms]) => [canonical, ...synonyms]);
    for (const r of rows) expect(findTerms(r.ingredient_norm, groupTerms), `${r.ingredient} has no group`).toEqual([]);

    const options = ingredientOptions(rows);
    expect(options.map((o) => o.ingredient)).toEqual(rows.map((r) => r.ingredient));
    expect(options.map((o) => o.term)).toEqual(["fish sauce", "thai basil", "creme fraiche", "chives and dill"]);
    expect(options.map((o) => o.term)).toEqual(rows.map((r) => r.ingredient_norm));
  });
});

// S4 (coordinator default 2026-12-26, AC-12-32): an ingredient whose `ingredient_norm` holds terms of two lexicon
// skip-synonym groups ("lamb liver": `lamb` and `offal`) writes each group's canonical term. Interface expected (test
// writer's proposal, round 3; a rename goes through a TCR): every option carries `terms`, all the terms confirming
// that row writes to `user_skip_terms` (one term for an ingredient in one group or none; `term` stays the first).
describe("[S4, safety] an ingredient in two skip-synonym groups writes both group terms (AC-12-32, AC-07-12, AC-07-26)", () => {
  const liverDish = dishWith("kebab/common", { body: [{ ingredient: "Lamb liver" }, { ingredient: "onion" }] }, { country: "TR", main: "lamb_goat" });
  // A dish for each group alone, under a synonym: only the lamb group, only the offal group.
  const mutton = dishWith("stew/common", { body: [{ ingredient: "mutton" }, { ingredient: "potato" }] }, { country: "GB", format: "rice_plate", main: "lamb_goat" });
  const tripe = dishWith("soup/common", { body: [{ ingredient: "beef tripe" }, { ingredient: "garlic" }] }, { country: "MX", main: "beef" });
  // The fixture mains carry their main ingredient as an ingredient; "lamb_goat" would rightly match lamb, so leave it out.
  const without = mains("M", 6, 0).filter((d) => d.main_ingredient !== "lamb_goat");
  const dishes = [liverDish, mutton, tripe, ...without];

  const liverOption = () => {
    const option = ingredientOptions(ingredientRows(liverDish)).find((o) => o.ingredient === "Lamb liver");
    expect(option, "the picker offers the dish's lamb liver").toBeTruthy();
    return option!;
  };

  it("the lexicon really puts lamb liver in two groups (the premise of this test)", () => {
    expect(skipGroup("lamb")).toContain("mutton");
    expect(skipGroup("offal")).toContain("liver");
    expect(skipGroup("offal")).toContain("tripe");
    expect(matchesSkip("mutton", "offal")).toBe(false);
    expect(matchesSkip("beef tripe", "lamb")).toBe(false);
  });

  it("the lamb liver option stores both group terms, lamb and offal; a one-group ingredient stores one term", () => {
    const option = liverOption();
    expect([...option.terms].sort()).toEqual(["lamb", "offal"]);
    expect(option.terms).toContain(option.term);
    const onion = ingredientOptions(ingredientRows(liverDish)).find((o) => o.ingredient === "onion")!;
    expect(onion.terms).toEqual(["onion"]);
  });

  it("every option's terms are stored the way user_skip_terms requires", () => {
    for (const o of ingredientOptions(ingredientRows(liverDish))) {
      expect(o.terms.length, o.ingredient).toBeGreaterThanOrEqual(1);
      for (const t of o.terms) expect(t, o.ingredient).toBe(t.trim().toLowerCase().replace(/\s+/g, " "));
    }
  });

  it.each(["today", "swap", "swipe", "eat_this", "home_fallback"] as const)(
    "%s: with the stored terms, the lamb liver dish, a mutton dish (lamb group) and a tripe dish (offal group) are all gone",
    async (surface) => {
      const before = idsOf(await eligibleFor(dishes, makeRules(), surface));
      expect(before).toEqual(expect.arrayContaining([liverDish.dish_id, mutton.dish_id, tripe.dish_id]));

      const after = idsOf(await eligibleFor(dishes, { ...makeRules(), skipTerms: [...liverOption().terms] }, surface));
      for (const gone of [liverDish, mutton, tripe]) expect(after, gone.dish_id).not.toContain(gone.dish_id);
      for (const kept of without) expect(after).toContain(kept.dish_id);
    },
  );
});

// Review finding F3 (review-correctness.md #3, AC-12-32 "the term written is the row's", AC-07-26): two rows of one dish
// can share their first term ("Lamb liver": lamb + offal; "Lamb shoulder": lamb). The request then names the row by its
// ingredient, and the server writes that row's terms only. Interface expected (test writer's proposal, round 4; a rename
// goes through a TCR): `pickIngredient(deps, userId, { versionId, term, ingredient })` and the route body
// `{ versionId, term, ingredient }`, where `ingredient` is the option's `ingredient` as `listIngredients` returned it.
describe("[F3] a pick writes the terms of the row the user tapped, never another row's (AC-12-32, AC-07-26)", () => {
  const kebab = dishWith("kebab2/common", { body: [{ ingredient: "Lamb liver" }, { ingredient: "Lamb shoulder" }, { ingredient: "onion" }] }, { country: "TR", main: "lamb_goat" });
  const rows = ingredientRows(kebab);

  function fakeDeps() {
    const catalog = snapshotFromRows([kebab]);
    const added: string[][] = [];
    const deps: PickerDeps = {
      eligibility: {
        sessionUserId: async () => USER,
        userRules: async () => makeRules(),
        catalog: async () => catalog,
        events: memoryEvents(),
        warn: () => {},
      },
      catalog: async () => catalog,
      ingredients: async (dishId) => (dishId === kebab.dish_id ? rows : []),
      addSkipTerms: async (_user, terms) => void added.push([...terms]),
      insertVersionChoice: async () => {
        throw new Error("not used");
      },
      undoVersionChoice: async () => false,
    };
    return { deps, written: () => added.flat().sort() };
  }

  it("the premise: both rows are offered, as two options, and both have lamb as their first term", () => {
    const options = ingredientOptions(rows);
    const liver = options.find((o) => o.ingredient === "Lamb liver");
    const shoulder = options.find((o) => o.ingredient === "Lamb shoulder");
    expect(liver, "Lamb liver offered").toBeTruthy();
    expect(shoulder, "Lamb shoulder offered").toBeTruthy();
    expect([...liver!.terms].sort()).toEqual(["lamb", "offal"]);
    expect(shoulder!.terms).toEqual(["lamb"]);
    expect(liver!.term).toBe("lamb");
    expect(shoulder!.term).toBe("lamb");
  });

  it("picking Lamb shoulder writes only lamb, never offal", async () => {
    const { deps, written } = fakeDeps();
    const outcome = await pickIngredient(deps, USER, { versionId: kebab.dish_id, term: "lamb", ingredient: "Lamb shoulder" } as never);
    expect(outcome.ok).toBe(true);
    expect(written()).toEqual(["lamb"]);
    if (outcome.ok) expect([...outcome.result.terms]).toEqual(["lamb"]);
  });

  it("picking Lamb liver writes both lamb and offal", async () => {
    const { deps, written } = fakeDeps();
    const outcome = await pickIngredient(deps, USER, { versionId: kebab.dish_id, term: "lamb", ingredient: "Lamb liver" } as never);
    expect(outcome.ok).toBe(true);
    expect(written()).toEqual(["lamb", "offal"]);
  });

  it("a request with only the shared first term never writes the other row's offal", async () => {
    const { deps, written } = fakeDeps();
    await pickIngredient(deps, USER, { versionId: kebab.dish_id, term: "lamb" });
    expect(written()).not.toContain("offal");
  });

  it("an ingredient that is not a row of the dish is refused and nothing is written", async () => {
    const { deps, written } = fakeDeps();
    const outcome = await pickIngredient(deps, USER, { versionId: kebab.dish_id, term: "lamb", ingredient: "Pork belly" } as never);
    expect(outcome.ok).toBe(false);
    expect(written()).toEqual([]);
  });

  it("POST /api/picker/ingredient passes the row's ingredient through: Lamb shoulder writes only lamb", async () => {
    const { deps, written } = fakeDeps();
    const request = new Request("http://localhost/api/picker/ingredient", {
      method: "POST",
      body: JSON.stringify({ versionId: kebab.dish_id, term: "lamb", ingredient: "Lamb shoulder" }),
    });
    const response = await pickIngredientResponse(request, deps);
    expect(response.status).toBe(200);
    expect(written()).toEqual(["lamb"]);
  });
});

// Safety review round 2, minor (picker.ts:175-185; AC-12-32 "every term confirming this row writes", AC-07-26): two
// listed rows can share a title but carry different term sets ("Lamb" whose phrase is "lamb liver": lamb + offal;
// "Lamb" whose phrase is "lamb": lamb). The request names the row by its title only, so the server cannot tell them
// apart. Safety first: tapping either writes the UNION of the terms of every row with that title, never fewer terms
// than the tapped row promised, and the pick is never refused.
describe("[safety] two rows with the same title write the union of their terms (AC-12-32, AC-07-26)", () => {
  const dish = dishWith("kebab3/common", { body: [{ ingredient: "Lamb" }, { ingredient: "onion" }] }, { country: "TR", main: "lamb_goat" });
  const base = { dish_id: dish.dish_id, tier: "body", prominence: 0.6, drives: [], is_optional: false } as const;
  const rows: DishIngredientRow[] = [
    { ...base, position: 1, ingredient: "Lamb", ingredient_norm: "lamb liver" },
    { ...base, position: 2, ingredient: "Lamb", ingredient_norm: "lamb" },
    { ...base, position: 3, ingredient: "onion", ingredient_norm: "onion" },
  ] as DishIngredientRow[];

  function fakeDeps() {
    const catalog = snapshotFromRows([dish]);
    const added: string[][] = [];
    const deps: PickerDeps = {
      eligibility: {
        sessionUserId: async () => USER,
        userRules: async () => makeRules(),
        catalog: async () => catalog,
        events: memoryEvents(),
        warn: () => {},
      },
      catalog: async () => catalog,
      ingredients: async (dishId) => (dishId === dish.dish_id ? rows : []),
      addSkipTerms: async (_user, terms) => void added.push([...terms]),
      insertVersionChoice: async () => {
        throw new Error("not used");
      },
      undoVersionChoice: async () => false,
    };
    return { deps, written: () => [...new Set(added.flat())].sort() };
  }

  it("the premise: two rows titled Lamb are listed, one with lamb and offal, one with lamb only", () => {
    const lambs = ingredientOptions(rows).filter((o) => o.ingredient === "Lamb");
    expect(lambs).toHaveLength(2);
    expect(lambs.map((o) => [...o.terms].sort().join("+")).sort()).toEqual(["lamb", "lamb+offal"]);
  });

  it.each(ingredientOptions(rows).filter((o) => o.ingredient === "Lamb").map((o) => [[...o.terms].sort().join("+"), o.term] as const))(
    "tapping the Lamb row with terms %s (sent term %s) writes lamb and offal",
    async (_terms, term) => {
      const { deps, written } = fakeDeps();
      const outcome = await pickIngredient(deps, USER, { versionId: dish.dish_id, term, ingredient: "Lamb" } as never);
      expect(outcome.ok, "a pick of a listed row is never refused").toBe(true);
      expect(written()).toEqual(["lamb", "offal"]);
      if (outcome.ok) expect([...outcome.result.terms].sort()).toEqual(["lamb", "offal"]);
    },
  );

  it.each(["lamb", "offal"])("a request for the Lamb row with term %s is never refused and writes lamb and offal", async (term) => {
    const { deps, written } = fakeDeps();
    const outcome = await pickIngredient(deps, USER, { versionId: dish.dish_id, term, ingredient: "Lamb" } as never);
    expect(outcome.ok, "never refused").toBe(true);
    expect(written()).toEqual(["lamb", "offal"]);
  });
});

// ---------------------------------------------------------------------------------------------- version picker

describe("[safety] the version picker lists only other versions that pass the user's rules (AC-12-30, AC-12-05, AC-11-49)", () => {
  const v = (id: string, extra: Partial<RowArgs> = {}) =>
    dishRow({ id, country: "FR", format: "pancake", main: "egg", pattern: "sweet", isCommonVersion: false, ...extra });
  const common = v("crepe/common", { isCommonVersion: true });
  const savoury = v("crepe/savoury");
  const sweet = v("crepe/sweet");
  const breaks = v("crepe/ham", { dietary: { pork_free: "not_compatible" } });
  const unknown = v("crepe/mystery", { dietary: { pork_free: "unknown" } });
  const pending = v("crepe/new", { source: "relabel_pending" });
  const notForMe = v("crepe/banana");
  const otherConcept = dishRow({ id: "galette/common", country: "FR", format: "pancake", main: "egg" });
  const dishes = [common, savoury, sweet, breaks, unknown, pending, notForMe, otherConcept, ...mains("M", 3, 0)];
  const rules: UserRules = { ...makeRules(["pork_free"]), notForMe: [notForMe.dish_id] };

  it("offers exactly the concept's other eligible versions: never the shown one, another concept, a rule breaker, an unknown, a relabel_pending or a Not for me version", async () => {
    const options = versionOptions(await eligibleFor(dishes, rules), common.dish_id);
    expect(options.map((o) => o.versionId).sort()).toEqual([savoury.dish_id, sweet.dish_id].sort());
  });

  it("each option carries the version id and a name to show (AC-12-24)", async () => {
    const options = versionOptions(await eligibleFor(dishes, rules), common.dish_id);
    for (const o of options) {
      expect(typeof o.versionId).toBe("string");
      expect(o.name, o.versionId).toBeTruthy();
    }
  });

  it("opened on a non-common version, the common version is offered when it passes", async () => {
    const options = versionOptions(await eligibleFor(dishes, rules), sweet.dish_id);
    expect(options.map((o) => o.versionId).sort()).toEqual([common.dish_id, savoury.dish_id].sort());
  });

  it("with no other version that passes, the picker has no option (it then says No other version fits your rules.)", async () => {
    const strict: UserRules = { ...rules, notForMe: [notForMe.dish_id, savoury.dish_id, sweet.dish_id] };
    expect(versionOptions(await eligibleFor(dishes, strict), common.dish_id)).toEqual([]);
  });

  it("a concept with one version offers nothing", async () => {
    expect(versionOptions(await eligibleFor(dishes, rules), otherConcept.dish_id)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------ version picker: the version note

describe("version picker rows carry the version note from the catalog snapshot (DESIGN 5.9a, AC-11-59; #300)", () => {
  const v = (id: string, note: string | null, extra: Partial<RowArgs> = {}) => ({
    ...dishRow({ id, country: "FR", format: "pancake", main: "egg", pattern: "sweet", isCommonVersion: false, ...extra }),
    version_note: note,
  });
  const common = v("crepe/common", "The plain buttered crepe.", { isCommonVersion: true });
  const savoury = v("crepe/savoury", "Buckwheat batter with ham and cheese.");
  const sweet = v("crepe/sweet", null);
  const blank = v("crepe/blank", "   ");
  const dishes = [common, savoury, sweet, blank, ...mains("M", 3, 0)];

  it("each option has versionNote: the note when the version has one, null when it has none or a blank one", async () => {
    const options = versionOptions(await eligibleFor(dishes, makeRules()), common.dish_id);
    const byId = Object.fromEntries(options.map((o) => [o.versionId, (o as { versionNote?: unknown }).versionNote]));
    expect(byId).toEqual({
      [savoury.dish_id]: "Buckwheat batter with ham and cheese.",
      [sweet.dish_id]: null,
      [blank.dish_id]: null,
    });
  });
});

// ------------------------------------------------------------------- version pick on a Today card (round 2)

// Today batch round 2 [safety] (review-safety 1, review-design 2, review-correctness 8; coordinator 2026-12-27): after
// "Not the version I know" the Today card must show the picked version as the server builds it, with that version's
// notes ("Ask for it without the pork." AC-07-04, "Skip the ..." AC-07-12), hidden-ingredient risks (AC-07-15) and
// the user's diet rules (AC-07-14), before any reload: a version can be eligible only together with its note.
//
// Interface pinned here (proposed by the test writer; a rename goes through a test change request): POST
// /api/picker/version also takes the Today card's `slot`, `segment` and `sessionId`; with them its `result` carries
// `pick`: the picked version as a TodayPickView (src/server/today/picks.ts) built only from
// getEligibleDishes(userId, "today") (AC-07-17). Other surfaces send no slot and are unchanged.
describe("[safety] a version pick on a Today card answers the picked version's card, built on the server (AC-02-36, AC-07-04, AC-07-12, AC-07-15)", () => {
  const SESSION = "22222222-2222-4222-8222-222222222222";
  const version = (id: string, extra: Partial<RowArgs> = {}, risks: string | null = null): DishRow => ({
    ...dishRow({ id, country: "VN", format: "noodle_soup", main: "beef", isCommonVersion: id.endsWith("/common"), ...extra }),
    hidden_ingredient_risks: risks,
  });
  const common = version("pho/common");
  const porkOnRequest = version("pho/pork", { dietary: { pork_free: "omit_on_request" } }, "Fish sauce in the broth.");
  const herb = {
    ...dishWith("pho/herb", { body: [{ ingredient: "beef" }], accent: [{ ingredient: "cilantro", optional: true }] }, { country: "VN" }),
    is_common_version: false,
  } as DishRow;
  const dishes = [common, porkOnRequest, herb, ...mains("M", 4, 0)];
  const rules: UserRules = { ...makeRules(["pork_free"]), skipTerms: ["cilantro"] };

  function depsFor(): PickerDeps {
    const catalog = snapshotFromRows(dishes);
    const deps = {
      eligibility: {
        sessionUserId: async () => USER,
        userRules: async () => rules,
        catalog: async () => catalog,
        events: memoryEvents(),
        warn: () => {},
      },
      catalog: async () => catalog,
      ingredients: async () => [],
      addSkipTerms: async () => {},
      insertVersionChoice: async () => ({ id: "33333333-3333-4333-8333-333333333333" }),
      undoVersionChoice: async () => true,
      // What a Today pick view needs beyond eligibility (the Taste of home flag), as CardSignalDeps has it.
      userContext: async () => ({
        homes: [],
        favourites: [],
        profile: null,
        history: { homes: [], eaten: [], loved: [], liked: [] },
        afterFirstBatch: false,
      }),
    };
    return deps as unknown as PickerDeps;
  }

  async function pickOnCard(pickedVersionId: string) {
    const response = await pickVersionResponse(
      new Request("http://test/api/picker/version", {
        method: "POST",
        body: JSON.stringify({ versionId: common.dish_id, pickedVersionId, slot: 2, segment: "cook", sessionId: SESSION }),
      }),
      depsFor(),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: Record<string, unknown> };
    return body.result as {
      choiceId?: string;
      pick?: {
        slot: number;
        segment: string;
        dietaryRules: string[];
        notes: { text: string }[];
        dish: { dishId: string; hiddenIngredientRisks: string | null };
      } | null;
    };
  }

  it("a version eligible only with its note: the answer's pick carries that note, its risks and the user's diet rules", async () => {
    const result = await pickOnCard(porkOnRequest.dish_id);
    expect(result.choiceId).toBeTruthy();
    expect(result.pick, "the answer carries the server-built card").toBeTruthy();
    expect(result.pick).toMatchObject({ slot: 2, segment: "cook", dish: { dishId: porkOnRequest.dish_id } });
    expect(result.pick!.notes.map((n) => n.text)).toContain("Ask for it without the pork.");
    expect(result.pick!.dish.hiddenIngredientRisks).toBe("Fish sauce in the broth.");
    expect(result.pick!.dietaryRules).toContain("pork_free");
  });

  it("a version with an optional ingredient the user skips: the answer's pick carries the Skip note", async () => {
    const result = await pickOnCard(herb.dish_id);
    expect(result.pick, "the answer carries the server-built card").toBeTruthy();
    expect(result.pick!.dish.dishId).toBe(herb.dish_id);
    expect(result.pick!.notes.map((n) => n.text).join(" ")).toMatch(/Skip the cilantro\./i);
  });
});

// ------------------------------------------------------------------- Undo of a version pick on a Today card (round 2)

// Today batch round 2 [safety] (review-safety-r2 finding 1, coordinator 2026-12-27): the caption's Undo of "Not the
// version I know" must never put back the old version when a rule added since the switch excludes it (PRD rule 2,
// AC-02-36, AC-07-17, AC-07-18, AC-07-26), the same contract as Not for me's Undo (`restored`, #249).
//
// Interface pinned here (proposed by the safety reviewer; a rename goes through a test change request): POST
// /api/picker/undo-version also takes `versionId` (the version the card showed before the pick) and the Today card's
// `slot`, `segment` and `sessionId`; with them its `result` carries `pick`: the old version as a TodayPickView built
// from a fresh getEligibleDishes(userId, "today") read, or null when that read no longer returns it. Other surfaces
// send `{ choiceId }` alone and are unchanged.
describe("[safety] Undo of a version pick on a Today card answers the old version re-checked, never a rule breaker (AC-02-36, AC-07-17, AC-07-18, AC-07-26)", () => {
  const SESSION = "22222222-2222-4222-8222-222222222222";
  const CHOICE = "33333333-3333-4333-8333-333333333333";
  // A: the version the card showed first; it holds peanut (not optional). B: the version the user switched to.
  const satayA = {
    ...dishWith("satay/common", { body: [{ ingredient: "chicken" }], accent: [{ ingredient: "peanut" }] }, { country: "ID" }),
    is_common_version: true,
  } as DishRow;
  const satayB = {
    ...dishWith("satay/plain", { body: [{ ingredient: "chicken" }] }, { country: "ID" }),
    is_common_version: false,
  } as DishRow;

  /** Version A with a pork_free status of its own (same id and grammar). */
  const oldWith = (pork_free: "not_compatible" | "unknown") =>
    ({
      ...dishRow({ id: satayA.dish_id, country: "ID", format: "noodle_soup", main: "beef", dietary: { pork_free } }),
      flavour_grammar: satayA.flavour_grammar,
      is_common_version: true,
    }) as DishRow;

  function depsFor(dishes: readonly DishRow[], rules: { current: UserRules }) {
    const catalog = snapshotFromRows(dishes);
    const undone: string[] = [];
    const deps = {
      eligibility: {
        sessionUserId: async () => USER,
        userRules: async () => rules.current,
        catalog: async () => catalog,
        events: memoryEvents(),
        warn: () => {},
      },
      catalog: async () => catalog,
      ingredients: async () => [],
      addSkipTerms: async () => {},
      insertVersionChoice: async () => ({ id: CHOICE }),
      undoVersionChoice: async (_user: string, id: string) => {
        undone.push(id);
        return true;
      },
      userContext: async () => ({
        homes: [],
        favourites: [],
        profile: null,
        history: { homes: [], eaten: [], loved: [], liked: [] },
        afterFirstBatch: false,
      }),
    };
    return { deps: deps as unknown as PickerDeps, undone };
  }

  async function undoOnCard(deps: PickerDeps) {
    const response = await undoVersionResponse(
      new Request("http://test/api/picker/undo-version", {
        method: "POST",
        body: JSON.stringify({ choiceId: CHOICE, versionId: satayA.dish_id, slot: 2, segment: "cook", sessionId: SESSION }),
      }),
      deps,
    );
    const body = (await response.json()) as { result?: Record<string, unknown> };
    return { status: response.status, body, result: (body.result ?? {}) as { choiceId?: string; pick?: { slot: number; segment: string; dish: { dishId: string } } | null } };
  }

  it("rules unchanged since the switch: the answer's pick is the old version's card, from the strict read", async () => {
    const rules = { current: makeRules() };
    const { deps, undone } = depsFor([satayA, satayB, ...mains("M", 4, 0)], rules);
    const { status, result } = await undoOnCard(deps);
    expect(status).toBe(200);
    expect(undone).toEqual([CHOICE]);
    expect(result, "the answer carries the re-checked old card").toHaveProperty("pick");
    expect(result.pick).toMatchObject({ slot: 2, segment: "cook", dish: { dishId: satayA.dish_id } });
  });

  it.each([
    ["a skip term the old version holds (peanut, added on another card)", { ...makeRules(), skipTerms: ["peanut"] } as UserRules, satayA],
    ["a diet rule the old version breaks", makeRules(["pork_free"]), oldWith("not_compatible")],
    ["a diet rule the old version has unknown composition for", makeRules(["pork_free"]), oldWith("unknown")],
  ])("after %s: the answer's pick is null and never names the old version", async (_name, added, oldVersion) => {
    const rules = { current: makeRules() };
    const catalogRows = [oldVersion, satayB, ...mains("M", 4, 0)];
    // Fixture guard: before the rule both versions pass; after it the old one does not and the switched one does.
    expect(idsOf(await eligibleFor(catalogRows, makeRules()))).toEqual(expect.arrayContaining([satayA.dish_id, satayB.dish_id]));
    const after = idsOf(await eligibleFor(catalogRows, added));
    expect(after).not.toContain(satayA.dish_id);
    expect(after).toContain(satayB.dish_id);
    const { deps } = depsFor(catalogRows, rules);
    // The rule is added between the switch and the caption's Undo.
    rules.current = added;
    const { status, body, result } = await undoOnCard(deps);
    expect(status).toBe(200);
    expect(result, "the answer says the old card cannot come back").toHaveProperty("pick", null);
    expect(JSON.stringify(body)).not.toContain(satayA.dish_id);
  });

  it("without the card fields (other surfaces) the route still answers `{ choiceId }` as before", async () => {
    const rules = { current: makeRules() };
    const { deps, undone } = depsFor([satayA, satayB, ...mains("M", 4, 0)], rules);
    const response = await undoVersionResponse(
      new Request("http://test/api/picker/undo-version", { method: "POST", body: JSON.stringify({ choiceId: CHOICE }) }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { result: { choiceId: string } }).result.choiceId).toBe(CHOICE);
    expect(undone).toEqual([CHOICE]);
  });
});

// ------------------------------------------------------------------------------------------------ #358
//
// AC-02-44 [safety] (coordinator default pending): two Undo requests for the same version pick both reach the server.
// The choice is undone once, nothing else is undone, and the second is answered as already undone (HTTP 200), with the
// old version's card re-checked at the time of that answer (never a remembered copy).
//
// Interface proposed here (a rename goes through a test change request):
//   - PickerDeps gains `versionChoiceUndone(userId, choiceId): Promise<boolean>`: true when the user's choice with that
//     id is already undone (`undone_at` set). `undoVersionChoice` keeps answering false for it.
//   - VersionUndoResult gains `alreadyUndone?: true` on the answer to a repeated Undo; on a Today card it still carries
//     `pick`, rebuilt from a fresh getEligibleDishes(userId, "today") read.
describe("#358 [safety] a repeated Undo of a version pick lands once and is answered as already undone (AC-02-44)", () => {
  const SESSION = "22222222-2222-4222-8222-222222222222";
  const CHOICE = "33333333-3333-4333-8333-333333333333";
  const OTHER = "44444444-4444-4444-8444-444444444444";
  const satayA = {
    ...dishWith("satay/common", { body: [{ ingredient: "chicken" }], accent: [{ ingredient: "peanut" }] }, { country: "ID" }),
    is_common_version: true,
  } as DishRow;
  const satayB = {
    ...dishWith("satay/plain", { body: [{ ingredient: "chicken" }] }, { country: "ID" }),
    is_common_version: false,
  } as DishRow;

  function depsFor(rules: { current: UserRules }) {
    const catalog = snapshotFromRows([satayA, satayB, ...mains("M", 4, 0)]);
    /** choice id -> undone; OTHER is an older live choice that must never be undone. */
    const choices = new Map<string, boolean>([
      [CHOICE, false],
      [OTHER, false],
    ]);
    const undoCalls: string[] = [];
    const deps = {
      eligibility: {
        sessionUserId: async () => USER,
        userRules: async () => rules.current,
        catalog: async () => catalog,
        events: memoryEvents(),
        warn: () => {},
      },
      catalog: async () => catalog,
      ingredients: async () => [],
      addSkipTerms: async () => {},
      insertVersionChoice: async () => ({ id: CHOICE }),
      undoVersionChoice: async (_user: string, id: string) => {
        undoCalls.push(id);
        if (choices.get(id) !== false) return false;
        choices.set(id, true);
        return true;
      },
      versionChoiceUndone: async (_user: string, id: string) => choices.get(id) === true,
      userContext: async () => ({
        homes: [],
        favourites: [],
        profile: null,
        history: { homes: [], eaten: [], loved: [], liked: [] },
        afterFirstBatch: false,
      }),
    };
    return { deps: deps as unknown as PickerDeps, choices, undoCalls };
  }

  async function undoOnCard(deps: PickerDeps, choiceId = CHOICE) {
    const response = await undoVersionResponse(
      new Request("http://test/api/picker/undo-version", {
        method: "POST",
        body: JSON.stringify({ choiceId, versionId: satayA.dish_id, slot: 2, segment: "cook", sessionId: SESSION }),
      }),
      deps,
    );
    const body = (await response.json()) as { result?: Record<string, unknown> };
    return { status: response.status, body, result: (body.result ?? {}) as Record<string, unknown> };
  }

  it("the second Undo answers 200 with alreadyUndone and the old version's card; the older choice stays live", async () => {
    const rules = { current: makeRules() };
    const { deps, choices } = depsFor(rules);
    const first = await undoOnCard(deps);
    expect(first.status).toBe(200);
    expect(first.result.alreadyUndone).toBeUndefined();
    const second = await undoOnCard(deps);
    expect(second.status, "a repeated Undo is not an error").toBe(200);
    expect(second.result).toMatchObject({ choiceId: CHOICE, alreadyUndone: true });
    expect(second.result.pick).toMatchObject({ slot: 2, segment: "cook", dish: { dishId: satayA.dish_id } });
    expect(choices.get(OTHER), "nothing else is undone").toBe(false);
  });

  it("two Undo requests at the same time both answer 200; exactly one is the first undo", async () => {
    const rules = { current: makeRules() };
    const { deps, choices } = depsFor(rules);
    const [a, b] = await Promise.all([undoOnCard(deps), undoOnCard(deps)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.result.alreadyUndone, b.result.alreadyUndone].filter((x) => x === true)).toHaveLength(1);
    expect(choices.get(OTHER)).toBe(false);
  });

  it("[safety] a rule added between the two requests: the repeated Undo answers pick null, never the old version", async () => {
    const rules = { current: makeRules() };
    const { deps } = depsFor(rules);
    expect((await undoOnCard(deps)).result.pick).toMatchObject({ dish: { dishId: satayA.dish_id } });
    rules.current = { ...makeRules(), skipTerms: ["peanut"] };
    const second = await undoOnCard(deps);
    expect(second.status).toBe(200);
    expect(second.result.alreadyUndone).toBe(true);
    expect(second.result).toHaveProperty("pick", null);
    expect(JSON.stringify(second.body)).not.toContain(satayA.dish_id);
  });

  it("a choice id the user never had still answers 404", async () => {
    const rules = { current: makeRules() };
    const { deps } = depsFor(rules);
    expect((await undoOnCard(deps, "55555555-5555-4555-8555-555555555555")).status).toBe(404);
  });
});
