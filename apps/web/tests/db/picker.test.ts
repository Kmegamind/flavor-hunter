/**
 * Issue #282: the shared ingredient and version picker against the local Supabase stack.
 *
 * Specs: docs/features/12-taste-model.md AC-12-05, AC-12-08, AC-12-24, AC-12-30; 07-dietary-safety.md AC-07-12,
 * AC-07-17, AC-07-26; 02-today.md AC-02-36; 04-feedback.md AC-04-07, AC-04-09; 05-my-taste.md AC-05-29. Owner decisions
 * 2026-12-25 (issue #282 brief): the ingredient picker lists that dish's `dish_ingredients`; the version picker lists
 * only versions that pass the user's rules; cancel records nothing.
 *
 * Storage: a picked ingredient goes to the existing `public.user_skip_terms` (the profile's `avoid_ingredients`). A
 * picked version needs new storage (issue comment 2026-12-25, "version_choice has no storage"): these tests expect
 * `public.user_version_choices` (one row per pick: `id`, `user_id`, `concept_id`, `version_id`, `created_at`,
 * `undone_at`; RLS like every user table; the fixture in ./helpers.ts), read into the taste rows as `versionChoices`
 * by `supabaseTasteRows` (src/server/taste/taste-input.ts), which Today and Swipe use.
 *
 * Server interface these tests expect (proposed by the test writer; see src/server/picker/picker.test.ts):
 *   src/server/picker/picker.ts         listIngredients, pickIngredient, listVersions, pickVersion, undoVersionPick
 *                                       (deps, userId, ...) -> { ok: true, result } | { ok: false, error }
 *   src/server/picker/supabase-deps.ts  supabasePickerDeps(client, catalog)
 *
 * Seeds its own catalog rows (ids starting with FHTEST-PICK-) and an engine_config row as the table owner; deletes
 * them and user A's rows afterwards. Any engine_config row active before is made active again. Synthetic data only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type DietaryRule } from "../../src/engine/types";
import { createCatalogCache, supabaseCatalogSource } from "../../src/server/catalog/snapshot";
import { getEligibleDishes } from "../../src/server/eligibility/service";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { answerFeedback, undoFeedback } from "../../src/server/feedback/answer";
import { supabaseFeedbackAnswerDeps } from "../../src/server/feedback/supabase-deps";
import {
  listIngredients,
  listVersions,
  pickIngredient,
  pickVersion,
  undoVersionPick,
} from "../../src/server/picker/picker";
import { supabasePickerDeps } from "../../src/server/picker/supabase-deps";
import { getSkipTerms, saveRules, saveSkipTerms } from "../../src/server/repos/onboarding";
import { summarizeRules } from "../../src/features/my-rules/summary";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const PREFIX = "FHTEST-PICK-";
const VERSION = "fh-picker-test-v1";
const USER_TABLES = [
  "user_version_choices",
  "user_rules",
  "user_skip_terms",
  "user_signals",
  "user_dish_lists",
  "feedback",
  "meal_logs",
  "app_events",
];

interface Item {
  readonly ingredient: string;
  readonly optional?: boolean;
}
interface SeedDish {
  readonly id: string;
  readonly concept: string;
  readonly common?: boolean;
  readonly source?: "catalog" | "relabel_pending";
  /** Rule statuses; a rule left out has no dish_dietary row (unknown). Default: every rule compatible. */
  readonly statuses?: Partial<Record<DietaryRule, string>>;
  readonly body: readonly Item[];
  readonly accent?: readonly Item[];
}

const ALL_COMPATIBLE = Object.fromEntries(DIETARY_RULES.map((r) => [r, "compatible"])) as Record<DietaryRule, string>;
const WITHOUT_PORK = Object.fromEntries(Object.entries(ALL_COMPATIBLE).filter(([rule]) => rule !== "pork_free"));

// The dish the user answers, two other dishes with cilantro (one under its synonym), one where it is optional, and one
// without it. Then one concept with versions that pass and fail user A's rules (pork_free).
const PHO = `${PREFIX}PHO/ref`;
const SALSA = `${PREFIX}SALSA/ref`;
const CHUTNEY = `${PREFIX}CHUTNEY/ref`;
const TACOS = `${PREFIX}TACOS/ref`;
const PLAIN = `${PREFIX}PLAIN/ref`;
// Q3 (coordinator default 2026-12-26): a modified phrase ("fresh cilantro") and the lexicon synonym "coriander leaves".
const BANHMI = `${PREFIX}BANHMI/ref`;
const ALOO = `${PREFIX}ALOO/ref`;
// S4 (coordinator default 2026-12-26, AC-12-32): "lamb liver" holds terms of two lexicon groups (lamb, offal); one dish
// for each group alone, under a synonym.
const LIVER = `${PREFIX}LIVER/ref`;
const MUTTON = `${PREFIX}MUTTON/ref`;
const TRIPE = `${PREFIX}TRIPE/ref`;
// F3 (review-correctness.md #3, AC-12-32): two rows of one dish share their first term (lamb liver: lamb + offal;
// lamb shoulder: lamb).
const KEBAB = `${PREFIX}KEBAB/ref`;
const CREPE = `${PREFIX}CREPE`;
const C_COMMON = `${CREPE}/common`;
const C_SAVOURY = `${CREPE}/savoury`;
const C_SWEET = `${CREPE}/sweet`;
const C_HAM = `${CREPE}/ham`;
const C_MYSTERY = `${CREPE}/mystery`;
const C_PENDING = `${CREPE}/new`;

const DISHES: readonly SeedDish[] = [
  { id: PHO, concept: PHO, body: [{ ingredient: "rice noodles" }, { ingredient: "beef" }], accent: [{ ingredient: "Cilantro" }] },
  { id: SALSA, concept: SALSA, body: [{ ingredient: "cilantro" }, { ingredient: "tomato" }] },
  { id: CHUTNEY, concept: CHUTNEY, body: [{ ingredient: "coriander leaf" }, { ingredient: "lentils" }] },
  { id: TACOS, concept: TACOS, body: [{ ingredient: "corn tortilla" }], accent: [{ ingredient: "cilantro", optional: true }] },
  { id: PLAIN, concept: PLAIN, body: [{ ingredient: "rice" }] },
  { id: BANHMI, concept: BANHMI, body: [{ ingredient: "fresh cilantro" }, { ingredient: "Thai basil" }] },
  { id: ALOO, concept: ALOO, body: [{ ingredient: "coriander leaves" }, { ingredient: "potato" }] },
  { id: LIVER, concept: LIVER, body: [{ ingredient: "lamb liver" }, { ingredient: "onion" }] },
  { id: MUTTON, concept: MUTTON, body: [{ ingredient: "mutton" }, { ingredient: "potato" }] },
  { id: TRIPE, concept: TRIPE, body: [{ ingredient: "beef tripe" }, { ingredient: "garlic" }] },
  { id: KEBAB, concept: KEBAB, body: [{ ingredient: "lamb liver" }, { ingredient: "lamb shoulder" }, { ingredient: "onion" }] },
  { id: C_COMMON, concept: CREPE, common: true, body: [{ ingredient: "wheat flour" }] },
  { id: C_SAVOURY, concept: CREPE, body: [{ ingredient: "buckwheat flour" }] },
  { id: C_SWEET, concept: CREPE, body: [{ ingredient: "sugar" }] },
  { id: C_HAM, concept: CREPE, statuses: { ...ALL_COMPATIBLE, pork_free: "not_compatible" }, body: [{ ingredient: "ham" }] },
  { id: C_MYSTERY, concept: CREPE, statuses: WITHOUT_PORK, body: [{ ingredient: "filling" }] },
  { id: C_PENDING, concept: CREPE, source: "relabel_pending", statuses: {}, body: [{ ingredient: "egg" }] },
];

async function seedDish(db: pg.ClientBase, d: SeedDish): Promise<void> {
  const flavour = FLAVOUR_DIMENSIONS.map((dim) => (dim === "chili_heat" ? 0 : 0.5));
  const item = (i: Item) => ({ ingredient: i.ingredient, prominence: 0.6, drives: [], ...(i.optional ? { optional: true } : {}) });
  const grammar = { base: [], body: d.body.map(item), accent: (d.accent ?? []).map(item) };
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates, is_common_version)
     values ($1, $2, $3, 'flavor_hunter_catalog', 'test', 'Picker test dish', $4,
             'picker test dish ' || $1, 'Test', null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 7}`).join(", ")}, null, $5::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb, $6)`,
    [d.id, d.concept, d.source ?? "catalog", d.id.split("/")[1] ?? null, JSON.stringify(grammar), d.common ?? d.concept === d.id, ...flavour],
  );
  // dish_ingredients as the pipeline builds it (marts/dish_ingredients.sql): one row per grammar item.
  for (const tier of ["body", "accent"] as const) {
    const items = tier === "body" ? d.body : (d.accent ?? []);
    for (const [i, it] of items.entries()) {
      await db.query(
        `insert into public.dish_ingredients (dish_id, tier, position, ingredient, ingredient_norm, prominence, drives, is_optional)
         values ($1, $2, $3, $4, lower($4), 0.6, array[]::text[], $5)`,
        [d.id, tier, i + 1, it.ingredient, it.optional === true],
      );
    }
  }
  for (const [rule, status] of Object.entries(d.statuses ?? ALL_COMPATIBLE)) {
    await db.query(
      `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
       values ($1, $2, $3, 'label', 'test', $3)`,
      [d.id, rule, status],
    );
  }
}

async function cleanup(db: pg.ClientBase): Promise<void> {
  for (const table of USER_TABLES) {
    // user_version_choices does not exist before #282's migration; the other tables do.
    await db.query(`delete from public.${table} where user_id = any($1)`, [[A, B]]).catch((err: Error) => {
      if (table !== "user_version_choices") throw err;
    });
  }
  await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]); // dietary and ingredient rows cascade
  await db.query(`delete from public.engine_config where version = $1`, [VERSION]);
}

describe("the shared picker on the local stack (#282)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("with seeded catalog rows and user A", () => {
    let db: pg.Client;
    let clientA: SupabaseClient;
    let clientB: SupabaseClient;
    let previouslyActive: string | null = null;
    const catalogFor = (client: SupabaseClient) => {
      const cache = createCatalogCache(supabaseCatalogSource(client), { log: () => {} });
      return () => cache.get();
    };
    const pickerA = () => supabasePickerDeps(clientA, catalogFor(clientA));
    const eligibleIds = async (surface: "today" | "swipe" | "swap" | "eat_this" | "home_fallback") => {
      const r = await getEligibleDishes(A, surface, supabaseEligibilityDeps(clientA, catalogFor(clientA)));
      return r.dishes.map((d) => d.dish.dishId).filter((id) => id.startsWith(PREFIX));
    };
    const skipRows = async () =>
      (await db.query<{ term: string }>(`select term from public.user_skip_terms where user_id = $1 order by term`, [A])).rows.map((r) => r.term);
    const choiceRows = async (user = A) =>
      (
        await db.query(
          `select id, user_id, concept_id, version_id, created_at, undone_at from public.user_version_choices
            where user_id = $1 order by created_at`,
          [user],
        )
      ).rows;

    beforeAll(async () => {
      db = await connectDb();
      await cleanup(db);
      const { rows } = await db.query<{ version: string }>(
        `update public.engine_config set is_active = false where is_active returning version`,
      );
      previouslyActive = rows[0]?.version ?? null;
      await db.query(`insert into public.engine_config (version, config, is_active) values ($1, $2, true)`, [
        VERSION,
        JSON.stringify({ ...DEFAULT_ENGINE_CONFIG, version: VERSION }),
      ]);
      for (const d of DISHES) await seedDish(db, d);
      clientA = await signedInClient("A");
      clientB = await signedInClient("B");
    }, 60_000);

    beforeEach(async () => {
      for (const table of USER_TABLES) {
        await db.query(`delete from public.${table} where user_id = any($1)`, [[A, B]]).catch((err: Error) => {
          if (table !== "user_version_choices") throw err;
        });
      }
      await saveRules(clientA, A, ["pork_free"]);
    });

    afterAll(async () => {
      if (db) {
        await cleanup(db);
        if (previouslyActive) {
          await db.query(`update public.engine_config set is_active = true where version = $1`, [previouslyActive]);
        }
        await db.end();
      }
    });

    // ------------------------------------------------------------------------------------ ingredient picker

    it("lists that dish's dish_ingredients, in tier and position order (AC-12-05)", async () => {
      const outcome = await listIngredients(pickerA(), A, PHO);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.result.options.map((o) => o.ingredient)).toEqual(["rice noodles", "beef", "Cilantro"]);
      for (const o of outcome.result.options) {
        expect(o.term, `${o.ingredient}: term`).toBeTruthy();
        expect(typeof o.optional, `${o.ingredient}: optional`).toBe("boolean");
      }
    });

    it("a relabel_pending dish is not found: its ingredients are not listed (AC-11-49)", async () => {
      const outcome = await listIngredients(pickerA(), A, C_PENDING);
      expect(outcome).toEqual({ ok: false, error: "not_found" });
    });

    it("[safety] a picked ingredient joins user_skip_terms, and that dish and every dish with it leave every surface (AC-07-26, AC-07-12, AC-07-17)", async () => {
      for (const surface of ["today", "swipe"] as const) {
        expect(await eligibleIds(surface), `${surface} before`).toEqual(expect.arrayContaining([PHO, SALSA, CHUTNEY, TACOS, PLAIN]));
      }
      const listed = await listIngredients(pickerA(), A, PHO);
      if (!listed.ok) throw new Error("ingredients not listed");
      const cilantro = listed.result.options.find((o) => /cilantro/i.test(o.ingredient))!;

      const outcome = await pickIngredient(pickerA(), A, { versionId: PHO, term: cilantro.term });
      expect(outcome.ok).toBe(true);
      expect(await skipRows()).toEqual([cilantro.term]);
      expect(await getSkipTerms(clientA, A)).toEqual([cilantro.term]); // Food rules and My rules read this list (AC-05-29)

      for (const surface of ["today", "swipe", "swap", "eat_this", "home_fallback"] as const) {
        const ids = await eligibleIds(surface);
        for (const gone of [PHO, SALSA, CHUTNEY]) expect(ids, `${surface}: ${gone}`).not.toContain(gone);
        for (const kept of [TACOS, PLAIN]) expect(ids, `${surface}: ${kept}`).toContain(kept);
      }
    });

    it("[Q3, safety] fresh cilantro is stored as the lexicon group term cilantro, shows in Food rules, and removes the coriander-leaves dish on every surface (AC-07-12, AC-07-26, AC-05-29)", async () => {
      const listed = await listIngredients(pickerA(), A, BANHMI);
      if (!listed.ok) throw new Error("ingredients not listed");
      expect(listed.result.options.map((o) => [o.ingredient, o.term])).toEqual([
        ["fresh cilantro", "cilantro"],
        ["Thai basil", "thai basil"],
      ]);
      for (const surface of ["today", "swipe"] as const) {
        expect(await eligibleIds(surface), `${surface} before`).toEqual(expect.arrayContaining([BANHMI, ALOO]));
      }

      const fresh = listed.result.options.find((o) => o.ingredient === "fresh cilantro")!;
      expect((await pickIngredient(pickerA(), A, { versionId: BANHMI, term: fresh.term })).ok).toBe(true);
      expect(await skipRows()).toEqual(["cilantro"]);
      expect(await getSkipTerms(clientA, A)).toEqual(["cilantro"]); // Food rules lists the stored term (AC-05-29)

      for (const surface of ["today", "swipe", "swap", "eat_this", "home_fallback"] as const) {
        const ids = await eligibleIds(surface);
        for (const gone of [BANHMI, ALOO, PHO, SALSA, CHUTNEY]) expect(ids, `${surface}: ${gone}`).not.toContain(gone);
        expect(ids, `${surface}: ${PLAIN}`).toContain(PLAIN);
      }
    });

    it("[Q3, safety] the server stores the group term even when the request carries the dish's raw phrase", async () => {
      const outcome = await pickIngredient(pickerA(), A, { versionId: BANHMI, term: "fresh cilantro" });
      expect(outcome.ok).toBe(true);
      expect(await skipRows()).toEqual(["cilantro"]);
      expect(await eligibleIds("today")).not.toContain(ALOO);
    });

    it("[Q3] an ingredient with no lexicon group is stored as its normalised phrase, never dropped", async () => {
      const outcome = await pickIngredient(pickerA(), A, { versionId: BANHMI, term: "thai basil" });
      expect(outcome.ok).toBe(true);
      expect(await skipRows()).toEqual(["thai basil"]);
      expect(await getSkipTerms(clientA, A)).toEqual(["thai basil"]);
      const ids = await eligibleIds("today");
      expect(ids).not.toContain(BANHMI);
      expect(ids).toContain(ALOO);
    });

    // S4 (coordinator default 2026-12-26, AC-12-32): confirming a row in two lexicon groups writes each group's term,
    // Food rules shows both, and a dish with either term leaves every surface. Options carry `terms` (round 3 proposal).
    it("[S4, safety] lamb liver writes both group terms lamb and offal; Food rules shows both; a dish with either term leaves every surface (AC-12-32, AC-07-12, AC-05-29)", async () => {
      const listed = await listIngredients(pickerA(), A, LIVER);
      if (!listed.ok) throw new Error("ingredients not listed");
      const liver = listed.result.options.find((o) => o.ingredient === "lamb liver");
      expect(liver, "the picker offers lamb liver").toBeTruthy();
      expect([...liver!.terms].sort()).toEqual(["lamb", "offal"]);
      for (const surface of ["today", "swipe"] as const) {
        expect(await eligibleIds(surface), `${surface} before`).toEqual(expect.arrayContaining([LIVER, MUTTON, TRIPE, PLAIN]));
      }

      expect((await pickIngredient(pickerA(), A, { versionId: LIVER, term: liver!.term })).ok).toBe(true);
      expect(await skipRows()).toEqual(["lamb", "offal"]);
      const shown = await getSkipTerms(clientA, A); // Food rules and My rules read this list (AC-05-29)
      expect([...shown].sort()).toEqual(["lamb", "offal"]);
      const summary = summarizeRules({ rules: ["pork_free"], skipTerms: shown, heat: "medium", numbing: "a_little" });
      expect(summary).toContain("Skip lamb");
      expect(summary).toContain("Skip offal");

      for (const surface of ["today", "swipe", "swap", "eat_this", "home_fallback"] as const) {
        const ids = await eligibleIds(surface);
        for (const gone of [LIVER, MUTTON, TRIPE]) expect(ids, `${surface}: ${gone}`).not.toContain(gone);
        expect(ids, `${surface}: ${PLAIN}`).toContain(PLAIN);
      }
    });

    it("[S4, safety] the server writes both group terms even when the request carries the raw phrase or the other group's term", async () => {
      for (const term of ["lamb liver", "offal"]) {
        await db.query(`delete from public.user_skip_terms where user_id = $1`, [A]);
        const outcome = await pickIngredient(pickerA(), A, { versionId: LIVER, term });
        expect(outcome.ok, term).toBe(true);
        expect(await skipRows(), term).toEqual(["lamb", "offal"]);
        const ids = await eligibleIds("today");
        for (const gone of [LIVER, MUTTON, TRIPE]) expect(ids, `${term}: ${gone}`).not.toContain(gone);
      }
    });

    // F3: the request names the tapped row by its ingredient (round 4 proposal: `{ versionId, term, ingredient }`).
    it("[F3] picking lamb shoulder writes only lamb, never offal; picking lamb liver writes both (AC-12-32, AC-07-26)", async () => {
      const listed = await listIngredients(pickerA(), A, KEBAB);
      if (!listed.ok) throw new Error("ingredients not listed");
      const shoulder = listed.result.options.find((o) => o.ingredient === "lamb shoulder");
      const liver = listed.result.options.find((o) => o.ingredient === "lamb liver");
      expect(shoulder, "lamb shoulder offered").toBeTruthy();
      expect(liver, "lamb liver offered").toBeTruthy();

      const pick = (o: { term: string; ingredient: string }) =>
        pickIngredient(pickerA(), A, { versionId: KEBAB, term: o.term, ingredient: o.ingredient } as never);
      expect((await pick(shoulder!)).ok).toBe(true);
      expect(await skipRows()).toEqual(["lamb"]);
      expect(await eligibleIds("today"), "a tripe dish stays: offal was not picked").toContain(TRIPE);

      await db.query(`delete from public.user_skip_terms where user_id = $1`, [A]);
      expect((await pick(liver!)).ok).toBe(true);
      expect(await skipRows()).toEqual(["lamb", "offal"]);
      expect(await eligibleIds("today")).not.toContain(TRIPE);
    });

    it("picking keeps the skip terms the user set before in My rules", async () => {
      await saveSkipTerms(clientA, A, ["peanut"]);
      const outcome = await pickIngredient(pickerA(), A, { versionId: PHO, term: "rice noodles" });
      expect(outcome.ok).toBe(true);
      expect(await skipRows()).toEqual(["peanut", "rice noodles"]);
    });

    it("picking a term the user already skips is accepted and leaves one row", async () => {
      await saveSkipTerms(clientA, A, ["beef"]);
      const outcome = await pickIngredient(pickerA(), A, { versionId: PHO, term: "beef" });
      expect(outcome.ok).toBe(true);
      expect(await skipRows()).toEqual(["beef"]);
    });

    it("a term that is not one of that dish's ingredients is refused and nothing is written (AC-12-05)", async () => {
      const outcome = await pickIngredient(pickerA(), A, { versionId: PHO, term: "tomato" });
      expect(outcome.ok).toBe(false);
      expect(await skipRows()).toEqual([]);
    });

    it("Undo of the How was it? answer keeps the picked skip term and the earlier one (AC-04-09, AC-12-08, AC-07-26)", async () => {
      await saveSkipTerms(clientA, A, ["peanut"]);
      const meal = (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
           values ($1, $2, 'today', now() - interval '2 hours', 'pending') returning id`,
          [A, PHO],
        )
      ).rows[0].id as string;
      expect((await pickIngredient(pickerA(), A, { versionId: PHO, term: "beef" })).ok).toBe(true);
      const feedback = supabaseFeedbackAnswerDeps(clientA);
      const answered = await answerFeedback(feedback, A, { mealLogId: meal, answer: "wouldnt_order", reasons: ["has_avoided"] });
      if (!answered.ok) throw new Error("answer not stored");
      expect((await undoFeedback(feedback, A, answered.result.feedbackId)).ok).toBe(true);
      expect(await skipRows()).toEqual(["beef", "peanut"]);
    });

    it("user B cannot add a skip term to user A (the pick writes only the caller's own rows)", async () => {
      const outcome = await pickIngredient(supabasePickerDeps(clientB, catalogFor(clientB)), A, { versionId: PHO, term: "beef" });
      expect(outcome.ok).toBe(false);
      expect(await skipRows()).toEqual([]);
    });

    // ------------------------------------------------------------------------------------ version picker

    it("[safety] lists only the concept's other versions that pass A's rules: no rule breaker, unknown or relabel_pending (AC-12-30)", async () => {
      const outcome = await listVersions(pickerA(), A, C_COMMON);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.result.options.map((o) => o.versionId).sort()).toEqual([C_SAVOURY, C_SWEET].sort());
    });

    it("with no other version that passes, the list is empty (the picker says No other version fits your rules.)", async () => {
      // Not for me on the two good versions leaves nothing that passes (07, AC-07-13).
      for (const id of [C_SAVOURY, C_SWEET]) {
        await db.query(`insert into public.user_signals (user_id, kind, dish_id, source) values ($1, 'negative', $2, 'card')`, [A, id]);
      }
      const outcome = await listVersions(pickerA(), A, C_COMMON);
      expect(outcome).toEqual({ ok: true, result: { options: [] } });
    });

    it("a picked version is stored as the version choice with every field set, and the taste rows read it (AC-12-05, AC-12-24)", async () => {
      const outcome = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
      expect(outcome.ok).toBe(true);
      const rows = await choiceRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: A, concept_id: CREPE, version_id: C_SAVOURY, undone_at: null });
      for (const field of ["id", "user_id", "concept_id", "version_id", "created_at"]) {
        expect(rows[0][field], field).not.toBeNull();
      }
      if (outcome.ok) expect(outcome.result.choiceId).toBe(rows[0].id);

      const taste = await supabaseTasteRows(clientA)(A);
      expect(taste.versionChoices).toEqual([
        expect.objectContaining({ id: rows[0].id, concept_id: CREPE, version_id: C_SAVOURY, undone_at: null }),
      ]);
    });

    it("[safety] a version that breaks A's rules, has unknown composition or is relabel_pending is refused and nothing is stored (AC-12-30)", async () => {
      for (const bad of [C_HAM, C_MYSTERY, C_PENDING]) {
        const outcome = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: bad });
        expect(outcome.ok, bad).toBe(false);
      }
      expect(await choiceRows()).toEqual([]);
    });

    it("a version of another concept, or the shown version itself, is refused", async () => {
      for (const picked of [SALSA, C_COMMON]) {
        const outcome = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: picked });
        expect(outcome.ok, picked).toBe(false);
      }
      expect(await choiceRows()).toEqual([]);
    });

    it("Undo clears that version choice and the version chosen before it is the choice again (AC-02-36, PRD rule 4)", async () => {
      const first = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
      const second = await pickVersion(pickerA(), A, { versionId: C_SAVOURY, pickedVersionId: C_SWEET });
      if (!first.ok || !second.ok) throw new Error("picks not stored");
      expect((await undoVersionPick(pickerA(), A, second.result.choiceId)).ok).toBe(true);

      const live = (await supabaseTasteRows(clientA)(A)).versionChoices.filter((c) => c.undone_at === null);
      expect(live.map((c) => c.version_id)).toEqual([C_SAVOURY]);
      // A second Undo of the same pick is answered as already undone, not as an error (AC-02-44).
      const again = await undoVersionPick(pickerA(), A, second.result.choiceId);
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.result.alreadyUndone).toBe(true);
    });

    // ---------------------------------------------- How was it? re-ask with the chosen version (Q1, 2026-12-26)
    // AC-12-05 ("re-asks with that version"), AC-04-08. The sheet stores the version choice when the version is confirmed;
    // the first Wouldn't order is never stored. Done on the re-ask sends `versionId` (the chosen version) with the
    // answer; `answerFeedback` then writes the feedback row, its signals and its list move on that version.
    describe("How was it? after Not the version I know (Q1)", () => {
      const mealOn = async (dishId: string) =>
        (
          await db.query(
            `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
             values ($1, $2, 'today', now() - interval '2 hours', 'pending') returning id`,
            [A, dishId],
          )
        ).rows[0].id as string;
      const feedbackRows = async (mealLogId: string) =>
        (
          await db.query(
            `select id, answer, reasons, version_id, signal_ids, undone_at from public.feedback where meal_log_id = $1`,
            [mealLogId],
          )
        ).rows;
      const mealState = async (mealLogId: string) =>
        (await db.query(`select feedback_state from public.meal_logs where id = $1`, [mealLogId])).rows[0].feedback_state;
      type ReAsk = Parameters<typeof answerFeedback>[2] & { versionId: string };

      it("Done records the re-asked answer on the chosen version: feedback row, signals and list move; the choice stays live", async () => {
        const meal = await mealOn(C_COMMON);
        const picked = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
        expect(picked.ok).toBe(true);

        const input: ReAsk = { mealLogId: meal, answer: "crave", reasons: [], versionId: C_SAVOURY };
        const outcome = await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, input);
        expect(outcome.ok).toBe(true);

        const rows = await feedbackRows(meal);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ answer: "crave", reasons: [], version_id: C_SAVOURY, undone_at: null });
        const signals = (
          await db.query(`select version_id, kind from public.user_signals where id = any($1::uuid[])`, [rows[0].signal_ids])
        ).rows;
        expect(signals.length).toBeGreaterThan(0);
        for (const s of signals) expect(s.version_id, `signal ${s.kind}`).toBe(C_SAVOURY);
        const lists = (
          await db.query(`select list, version_id, crave from public.user_dish_lists where user_id = $1 and removed_at is null`, [A])
        ).rows;
        expect(lists).toEqual([{ list: "liked", version_id: C_SAVOURY, crave: true }]);
        expect(await mealState(meal)).toBe("answered");
        // No other_version answer is stored: the first Wouldn't order never reached the server.
        expect(rows.some((r) => (r.reasons as string[]).includes("other_version"))).toBe(false);
        expect((await choiceRows()).map((r) => [r.version_id, r.undone_at])).toEqual([[C_SAVOURY, null]]);
      });

      // Round 3 (coordinator default 2026-12-26; AC-04-17, S3): Wouldn't order is allowed on the re-ask and is recorded
      // on the chosen version, with its chips (no "Not the version I know").
      it("Done records a re-asked Wouldn't order with its chips on the chosen version; the choice stays live (AC-04-17, AC-11-54)", async () => {
        const meal = await mealOn(C_COMMON);
        const picked = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
        expect(picked.ok).toBe(true);

        const input: ReAsk = { mealLogId: meal, answer: "wouldnt_order", reasons: ["too_spicy", "dont_show"], versionId: C_SAVOURY };
        const outcome = await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, input);
        expect(outcome.ok).toBe(true);

        const rows = await feedbackRows(meal);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ answer: "wouldnt_order", version_id: C_SAVOURY, undone_at: null });
        expect([...(rows[0].reasons as string[])].sort()).toEqual(["dont_show", "too_spicy"]);
        expect(rows[0].reasons as string[]).not.toContain("other_version");
        const signals = (
          await db.query(`select version_id, kind from public.user_signals where id = any($1::uuid[])`, [rows[0].signal_ids])
        ).rows;
        expect(signals.length).toBeGreaterThan(0);
        for (const s of signals) expect(s.version_id, `signal ${s.kind}`).toBe(C_SAVOURY);
        const lists = (
          await db.query(`select list, version_id from public.user_dish_lists where user_id = $1 and removed_at is null`, [A])
        ).rows;
        expect(lists).toEqual([{ list: "not_for_me", version_id: C_SAVOURY }]);
        expect(await mealState(meal)).toBe("answered");
        expect((await choiceRows()).map((r) => [r.version_id, r.undone_at])).toEqual([[C_SAVOURY, null]]);
      });

      it("Done records a re-asked Wouldn't order with no chip on the chosen version and moves no list (AC-04-17)", async () => {
        const meal = await mealOn(C_COMMON);
        expect((await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SWEET })).ok).toBe(true);
        const input: ReAsk = { mealLogId: meal, answer: "wouldnt_order", reasons: [], versionId: C_SWEET };
        expect((await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, input)).ok).toBe(true);
        const rows = await feedbackRows(meal);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ answer: "wouldnt_order", reasons: [], version_id: C_SWEET, undone_at: null });
        const lists = (await db.query(`select count(*)::int as n from public.user_dish_lists where user_id = $1`, [A])).rows[0].n;
        expect(lists).toBe(0);
        expect((await choiceRows()).map((r) => [r.version_id, r.undone_at])).toEqual([[C_SWEET, null]]);
      });

      // Review-safety minor 2 (AC-04-08, AC-04-17): the re-ask never stores "Not the version I know".
      it("[safety minor 2] a re-ask with other_version and a versionId is refused and writes nothing", async () => {
        const meal = await mealOn(C_COMMON);
        expect((await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY })).ok).toBe(true);
        const input: ReAsk = { mealLogId: meal, answer: "wouldnt_order", reasons: ["other_version"], versionId: C_SAVOURY };
        const outcome = await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, input);
        expect(outcome.ok).toBe(false);
        expect(await feedbackRows(meal)).toEqual([]);
        expect(await mealState(meal)).toBe("pending");
        const signals = (await db.query(`select count(*)::int as n from public.user_signals where user_id = $1`, [A])).rows[0].n;
        expect(signals).toBe(0);
        const lists = (await db.query(`select count(*)::int as n from public.user_dish_lists where user_id = $1`, [A])).rows[0].n;
        expect(lists).toBe(0);
      });

      it("a re-ask version of another concept is refused and nothing is stored", async () => {
        const meal = await mealOn(C_COMMON);
        const input: ReAsk = { mealLogId: meal, answer: "crave", reasons: [], versionId: SALSA };
        const outcome = await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, input);
        expect(outcome.ok).toBe(false);
        expect(await feedbackRows(meal)).toEqual([]);
        expect(await mealState(meal)).toBe("pending");
      });

      it("closing the sheet without answering keeps the version choice and records no answer; the meal still asks How was it?", async () => {
        const meal = await mealOn(C_COMMON);
        const picked = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
        expect(picked.ok).toBe(true);
        // The sheet closes here: no answer call.
        expect(await feedbackRows(meal)).toEqual([]);
        expect(await mealState(meal)).toBe("pending");
        const signals = (await db.query(`select count(*)::int as n from public.user_signals where user_id = $1`, [A])).rows[0].n;
        expect(signals).toBe(0);
        const live = (await supabaseTasteRows(clientA)(A)).versionChoices.filter((c) => c.undone_at === null);
        expect(live.map((c) => [c.concept_id, c.version_id])).toEqual([[CREPE, C_SAVOURY]]);
      });
    });

    // F1 (review-correctness.md #1, AC-11-54 "a user may update undone_at only"), as user_signals already does
    // (answer-scale.test.ts): a signed-in user may set undone_at on their own row and change no other column.
    it("[F1] a signed-in user may update undone_at alone on user_version_choices, not version_id, concept_id or created_at (AC-11-54)", async () => {
      const { rows } = await db.query<{ col: string; ok: boolean }>(
        `select c as col, has_column_privilege('authenticated', 'public.user_version_choices', c, 'update') as ok
           from unnest(array['concept_id', 'created_at', 'id', 'undone_at', 'user_id', 'version_id']) as c order by c`,
      );
      expect(rows).toEqual([
        { col: "concept_id", ok: false },
        { col: "created_at", ok: false },
        { col: "id", ok: false },
        { col: "undone_at", ok: true },
        { col: "user_id", ok: false },
        { col: "version_id", ok: false },
      ]);
    });

    it("[F1] through the API, user A's update of version_id, concept_id or created_at on their own choice is refused and the row is unchanged; undone_at is allowed (AC-11-54)", async () => {
      const outcome = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
      if (!outcome.ok) throw new Error("pick not stored");
      const id = outcome.result.choiceId;
      const before = await choiceRows();
      expect(before).toHaveLength(1);

      for (const patch of [{ version_id: C_SWEET }, { concept_id: SALSA }, { created_at: "2100-01-01T00:00:00Z" }]) {
        const { error } = await clientA.from("user_version_choices").update(patch).eq("id", id);
        expect(error, JSON.stringify(patch)).not.toBeNull();
        expect(await choiceRows(), JSON.stringify(patch)).toEqual(before);
      }

      const { error } = await clientA.from("user_version_choices").update({ undone_at: new Date().toISOString() }).eq("id", id);
      expect(error).toBeNull();
      expect((await choiceRows())[0].undone_at).not.toBeNull();
    });

    it("row level security: user B neither reads nor undoes A's version choices", async () => {
      const outcome = await pickVersion(pickerA(), A, { versionId: C_COMMON, pickedVersionId: C_SAVOURY });
      if (!outcome.ok) throw new Error("pick not stored");
      const { data, error } = await clientB.from("user_version_choices").select("id").eq("user_id", A);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      const undo = await undoVersionPick(supabasePickerDeps(clientB, catalogFor(clientB)), B, outcome.result.choiceId);
      expect(undo.ok).toBe(false);
      expect((await choiceRows()).map((r) => r.undone_at)).toEqual([null]);
    });
  });
});
