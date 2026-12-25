/**
 * Issue #258 (AC-11-49 [safety]; review-correctness finding 5, review-safety finding 2): a `relabel_pending` dish is
 * in public.dishes (readable by every signed-in user) but not reviewed. Server code that looks a dish up by an id the
 * client sends, or by an id stored in the user's own rows, treats it as not found: no 500, no dish name in the reply,
 * nothing written. Covered: favourites (add, cards, onboarding save), the taste ledger lists, Eat this, the
 * Passport place lookup and the Passport view (view-deps.ts), Recently eaten names and the feedback answer.
 *
 * Seeds two catalog rows as the table owner (ids starting with FHTEST-RLP-): one `catalog` dish with every rule
 * compatible (the guard that a real dish is still found) and one `relabel_pending` dish with every rule unknown, plus
 * an engine_config row; deletes them and user A's rows afterwards. Any engine_config row active before is restored.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../../src/engine/types";
import { createCatalogCache, supabaseCatalogSource } from "../../src/server/catalog/snapshot";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { addFavouriteResponse, favouriteCardsResponse } from "../../src/server/favourites/favourites";
import { supabaseFavouritesDeps } from "../../src/server/favourites/supabase-deps";
import { answerFeedback } from "../../src/server/feedback/answer";
import { loadRecentlyEaten } from "../../src/server/feedback/recent";
import {
  supabaseFeedbackAnswerDeps,
  supabaseRecentlyEatenDeps,
  supabaseRecentlyEatenStore,
} from "../../src/server/feedback/supabase-deps";
import { loadLedgerCounts, loadLedgerList } from "../../src/server/ledger/ledger";
import { supabaseLedgerDeps } from "../../src/server/ledger/supabase-deps";
import { eatThis } from "../../src/server/passport/eat-this";
import { loadPassport } from "../../src/server/passport/passport-view";
import { supabaseEatThisDeps } from "../../src/server/passport/supabase-deps";
import { supabasePassportViewDeps } from "../../src/server/passport/view-deps";
import { OnboardingInputError, saveFavourites } from "../../src/server/repos/onboarding";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const PREFIX = "FHTEST-RLP-";
const CATALOG = `${PREFIX}CAT/ref`;
const PENDING = `${PREFIX}NEW/ref`;
const CATALOG_NAME = "Relabel lookup catalog dish";
const PENDING_NAME = "Relabel lookup pending dish";
const CATALOG_REGION = "Relabel lookup catalog region";
const PENDING_REGION = "Relabel lookup pending region";
const VERSION = "fh-relabel-lookups-test-v1";
const USER_TABLES = ["user_favourites", "user_signals", "user_dish_lists", "feedback", "meal_logs", "app_events"];

async function seedDish(
  db: pg.ClientBase,
  id: string,
  source: string,
  name: string,
  region: string,
  status: string,
): Promise<void> {
  // No heat: user A has no heat setting, and a hot dish would be excluded for that reason alone.
  const flavour = FLAVOUR_DIMENSIONS.map((dim) => (dim === "chili_heat" ? 0 : 0.5));
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, $2, 'flavor_hunter_catalog', 'test', $3, null, lower($3), $5, null, null, 'main', 'main',
             false, true, 'llm_draft', 'test', ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 6}`).join(", ")},
             'Composition not reviewed yet: ask about every allergen.', $4::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)`,
    [id, source, name, JSON.stringify({ base: [], body: [{ ingredient: "rice", prominence: 0.9, drives: [] }], accent: [] }), region, ...flavour],
  );
  for (const rule of DIETARY_RULES) {
    await db.query(
      `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
       values ($1, $2, $3, 'label', 'test', $3)`,
      [id, rule, status],
    );
  }
}

const post = (body: unknown) =>
  new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("relabel_pending dishes in by-id lookups (AC-11-49)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let clientA: SupabaseClient;
    let previouslyActive: string | null = null;

    const eligibilityFor = (client: SupabaseClient) => {
      const cache = createCatalogCache(supabaseCatalogSource(client), { log: () => {} });
      return supabaseEligibilityDeps(client, () => cache.get());
    };
    const clearUser = async () => {
      for (const table of USER_TABLES) await db.query(`delete from public.${table} where user_id = $1`, [A]);
    };
    const count = async (query: string, params: unknown[]) => (await db.query(query, params)).rows[0].n as number;
    const meal = async (dishId: string): Promise<string> =>
      (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
           values ($1, $2, 'today', now() - interval '2 hours', 'pending') returning id`,
          [A, dishId],
        )
      ).rows[0].id;
    const signal = async (dishId: string, kind: string, source: string) =>
      db.query(`insert into public.user_signals (user_id, kind, dish_id, source) values ($1, $2, $3, $4)`, [
        A,
        kind,
        dishId,
        source,
      ]);

    beforeAll(async () => {
      db = await connectDb();
      await clearUser();
      await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]);
      await db.query(`delete from public.engine_config where version = $1`, [VERSION]);
      const { rows } = await db.query<{ version: string }>(
        `update public.engine_config set is_active = false where is_active returning version`,
      );
      previouslyActive = rows[0]?.version ?? null;
      await db.query(`insert into public.engine_config (version, config, is_active) values ($1, $2, true)`, [
        VERSION,
        JSON.stringify({ ...DEFAULT_ENGINE_CONFIG, version: VERSION }),
      ]);
      await seedDish(db, CATALOG, "catalog", CATALOG_NAME, CATALOG_REGION, "compatible");
      await seedDish(db, PENDING, "relabel_pending", PENDING_NAME, PENDING_REGION, "unknown");
      clientA = await signedInClient("A");
      await db.query(`delete from public.user_rules where user_id = $1`, [A]);
    }, 60_000);
    beforeEach(clearUser);
    afterAll(async () => {
      if (!db) return;
      await clearUser();
      await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]); // dietary rows cascade
      await db.query(`delete from public.engine_config where version = $1`, [VERSION]);
      if (previouslyActive) {
        await db.query(`update public.engine_config set is_active = true where version = $1`, [previouslyActive]);
      }
      await db.end();
    });

    // ------------------------------------------------------------------ favourites

    it("guard: the pending dish is really readable in public.dishes by a signed-in user", async () => {
      const { data, error } = await clientA.from("dishes").select("dish_id, source").eq("dish_id", PENDING);
      expect(error).toBeNull();
      expect(data).toEqual([{ dish_id: PENDING, source: "relabel_pending" }]);
    });

    it("POST /api/favourites with a pending dish id: 404 not_found, no name, no event; a catalog dish: 200", async () => {
      const deps = supabaseFavouritesDeps(clientA);
      const res = await addFavouriteResponse(post({ dishId: PENDING }), deps);
      const text = await res.text();
      expect(res.status).toBe(404);
      expect(text).not.toContain(PENDING_NAME);
      expect(
        await count(`select count(*)::int as n from public.app_events where user_id = $1 and event_name = 'favourite_added'`, [A]),
      ).toBe(0);

      const ok = await addFavouriteResponse(post({ dishId: CATALOG }), deps);
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain(CATALOG_NAME);
    });

    it("POST /api/favourites/cards: the pending dish's row is null and its name is not in the reply", async () => {
      const res = await favouriteCardsResponse(
        post({ favourites: [{ dishId: CATALOG }, { dishId: PENDING }] }),
        supabaseFavouritesDeps(clientA),
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(PENDING_NAME);
      const body = JSON.parse(text) as { cards: ({ name: string } | null)[] };
      expect(body.cards.map((c) => c?.name ?? null)).toEqual([CATALOG_NAME, null]);
    });

    it("onboarding saveFavourites with a pending dish id writes no favourite row (refused as input, never a 500)", async () => {
      let thrown: unknown = null;
      try {
        await saveFavourites(clientA, A, [{ dishId: CATALOG }, { dishId: PENDING }]);
      } catch (err) {
        thrown = err;
      }
      if (thrown !== null) expect(thrown).toBeInstanceOf(OnboardingInputError);
      expect(
        await count(`select count(*)::int as n from public.user_favourites where user_id = $1 and dish_id = $2`, [A, PENDING]),
      ).toBe(0);
    });

    it("guard: onboarding saveFavourites with a catalog dish id writes it", async () => {
      await saveFavourites(clientA, A, [{ dishId: CATALOG }]);
      expect(
        await count(`select count(*)::int as n from public.user_favourites where user_id = $1 and dish_id = $2`, [A, CATALOG]),
      ).toBe(1);
    });

    // ------------------------------------------------------------------ taste ledger

    it("ledger lists and counts leave a signal on a pending dish out (no row, no name)", async () => {
      await signal(CATALOG, "positive", "card");
      await signal(PENDING, "positive", "card");
      const deps = { ...supabaseLedgerDeps(clientA), eligibility: eligibilityFor(clientA) };
      const rows = await loadLedgerList(deps, A, "want_to_try");
      expect(rows.map((r) => r.dishId)).toEqual([CATALOG]);
      expect(JSON.stringify(rows)).not.toContain(PENDING_NAME);
      expect((await loadLedgerCounts(deps, A)).want_to_try).toBe(1);
    });

    // ------------------------------------------------------------------ Eat this and the Passport

    it("Eat this on a pending dish: not_eligible, no meal log, no stamp event; a catalog dish is logged", async () => {
      const deps = supabaseEatThisDeps(clientA, eligibilityFor(clientA));
      const r = await eatThis(deps, A, { dishId: PENDING, source: "today" });
      expect(r).toEqual({ ok: false, error: "not_eligible" });
      expect(await count(`select count(*)::int as n from public.meal_logs where user_id = $1`, [A])).toBe(0);
      expect(
        await count(`select count(*)::int as n from public.app_events where user_id = $1 and event_name = 'stamp_created'`, [A]),
      ).toBe(0);

      const ok = await eatThis(deps, A, { dishId: CATALOG, source: "today" });
      expect(ok).toMatchObject({ ok: true });
    });

    it("the Passport place lookup does not return a pending dish", async () => {
      const deps = supabaseEatThisDeps(clientA, eligibilityFor(clientA));
      const places = await deps.dishPlaces([CATALOG, PENDING]);
      expect([...places.keys()]).toEqual([CATALOG]);
    });

    it("the Passport view never shows a crafted meal log of a pending dish: no stamp, no name, no place", async () => {
      await meal(PENDING);
      await meal(CATALOG);
      const deps = { ...supabasePassportViewDeps(clientA), eligibility: eligibilityFor(clientA) };
      const names = await deps.dishNames([CATALOG, PENDING]);
      expect([...names.keys()]).toEqual([CATALOG]);

      const view = await loadPassport(deps, A);
      const stampIds = [...view.recent, ...view.groups.flatMap((g) => g.stamps)].map((s) => s.dishId);
      expect(stampIds).not.toContain(PENDING);
      expect(stampIds).toContain(CATALOG); // guard: the catalog meal is still stamped
      const text = JSON.stringify(view);
      expect(text).not.toContain(PENDING_NAME);
      expect(text).not.toContain(PENDING_REGION);
    });

    // ------------------------------------------------------------------ Recently eaten and feedback

    it("Recently eaten never names a pending dish", async () => {
      const names = await supabaseRecentlyEatenStore(clientA).dishNames([CATALOG, PENDING]);
      expect([...names.keys()]).toEqual([CATALOG]);
      expect([...names.values()]).not.toContain(PENDING_NAME);

      await meal(PENDING);
      await meal(CATALOG);
      const rows = await loadRecentlyEaten(supabaseRecentlyEatenDeps(clientA), A);
      expect(rows.map((r) => r.dishId)).toEqual([CATALOG]);
    });

    it("answering feedback on a meal of a pending dish: not_found, no feedback row, no signal, meal unchanged", async () => {
      const id = await meal(PENDING);
      const r = await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, {
        mealLogId: id,
        answer: "wouldnt_order",
        reasons: ["too_spicy", "dont_show"],
      });
      expect(r).toEqual({ ok: false, error: "not_found" });
      expect(await count(`select count(*)::int as n from public.feedback where user_id = $1`, [A])).toBe(0);
      expect(await count(`select count(*)::int as n from public.user_signals where user_id = $1`, [A])).toBe(0);
      expect(await count(`select count(*)::int as n from public.user_dish_lists where user_id = $1`, [A])).toBe(0);
      expect((await db.query(`select feedback_state from public.meal_logs where id = $1`, [id])).rows[0].feedback_state).toBe(
        "pending",
      );
    });

    it("guard: answering feedback on a meal of a catalog dish still works", async () => {
      const id = await meal(CATALOG);
      const r = await answerFeedback(supabaseFeedbackAnswerDeps(clientA), A, { mealLogId: id, answer: "crave", reasons: [] });
      expect(r.ok).toBe(true);
    });
  });
});
