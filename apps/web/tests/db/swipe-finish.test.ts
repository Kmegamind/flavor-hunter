/**
 * Issue #249: "Done" on the Swipe batch recap, on the local stack. `finishBatch` (src/server/swipe/swipe.ts) and the
 * database function behind it write the recap's final answers with the batch, in one transaction.
 *
 * Specs: docs/features/03-swipe.md AC-03-17, AC-03-33, AC-03-34, open questions 5 and 6 (closed 2026-12-25);
 * docs/features/12-taste-model.md AC-12-05, AC-12-08, AC-12-30; coordinator-confirmed default 2026-12-27 (a recap
 * "Not the version I know" pick waits for Done, is stored only if its chip is still on, and that dish keeps no answer).
 *
 * The database function is `finish_swipe_batch(p_batch_id, p_signals, p_snapshot, p_engine_version, p_final)`; the
 * migration's version is not pinned here. Synthetic dishes only; nothing here touches a live database.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish } from "../../src/engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import type { Dish } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import { finishBatch, getSwipeState, recordSwipe, type SwipeAnswerKind, type SwipeDeps } from "../../src/server/swipe/swipe";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { withTaste } from "../taste/route-fixtures";
import { apiClient, connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const TABLES = [
  "swipe_batches",
  "user_signals",
  "taste_profile_snapshots",
  "app_events",
  "user_dish_lists",
  "user_skip_terms",
  "user_version_choices",
];

// 14 meal-eligible mains, each concept with two versions (`/ref` and `/alt`), so the version picker has a choice.
const DISHES: Dish[] = Array.from({ length: 14 }, (_, i) =>
  ["ref", "alt"].map((v) =>
    withTaste(
      makeDish({
        dishId: `FHTEST-FIN-${i}/${v}`,
        conceptId: `FHTEST-FIN-${i}`,
        canonicalName: `Finish dish ${i} ${v}`,
        countryCode: `Y${String.fromCharCode(65 + i)}`,
        mealRole: "main",
      }),
    ),
  ),
).flat();
const CATALOG: CatalogSnapshot = {
  engineVersion: "fh-swipe-finish-test-v1",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes: DISHES,
  dishById: new Map(DISHES.map((d) => [d.dishId, d])),
  regionPriors: [],
  loadMs: 1,
};
const otherVersionOf = (shown: string) => {
  const concept = CATALOG.dishById.get(shown)!.conceptId;
  return DISHES.find((d) => d.conceptId === concept && d.dishId !== shown)!;
};

function depsFor(client: SupabaseClient): SwipeDeps {
  const catalog = async () => CATALOG;
  return {
    eligibility: supabaseEligibilityDeps(client, catalog),
    catalog,
    store: (userId) => supabaseSwipeStore(client, userId),
    profileStore: (userId) => supabaseProfileStore(client, userId),
    tasteRows: supabaseTasteRows(client),
    warn: () => {},
  };
}

type Final = {
  position: number;
  action: string;
  reasons: string[];
  want_to_eat: boolean;
  skip_terms: { term: string; ingredient: string }[];
  version_choice: { concept_id: string; version_id: string } | null;
};
const final = (position: number, action: string, over: Partial<Final> = {}): Final => ({
  position,
  action,
  reasons: [],
  want_to_eat: false,
  skip_terms: [],
  version_choice: null,
  ...over,
});

describe("Done on the Swipe recap (finish_swipe_batch)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = async () => {
      for (const t of TABLES) await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
    };

    /** A new batch with every card answered by `answerOf` (the recap is open, nothing applied). */
    async function answeredBatch(answerOf: (position: number) => SwipeAnswerKind) {
      const state = await getSwipeState(depsFor(asA));
      if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
      let last: Awaited<ReturnType<typeof recordSwipe>> = state;
      // The first batch is the onboarding batch: a No impression draws one replacement card at the end, at most
      // ONBOARDING_REPLACEMENTS_MAX (AC-01-24), so answer until the recap opens.
      for (let p = 1; last.kind === "batch" && last.swiped < last.total; p += 1) {
        expect(p, "the onboarding batch holds at most 13 cards (AC-01-24)").toBeLessThanOrEqual(13);
        last = await recordSwipe(depsFor(asA), { batchId: state.batchId, position: p, action: answerOf(p), input: "button" });
      }
      expect(last.kind === "batch" && last.swiped === last.total).toBe(true);
      return state;
    }

    const rpc = (client: SupabaseClient, batchId: string, p_final: Final[], p_signals: unknown[] = []) =>
      client.rpc("finish_swipe_batch", {
        p_batch_id: batchId,
        p_signals,
        p_snapshot: {},
        p_engine_version: "x",
        p_final,
      });

    /** Everything Done may write for A, to prove a refused call wrote none of it. */
    async function written(batchId: string) {
      const { rows } = await db.query(
        `select (select completed_at is null from public.swipe_batches where id = $2) as open,
                (select count(*)::int from public.user_signals where user_id = $1) as signals,
                (select count(*)::int from public.taste_profile_snapshots where user_id = $1) as snaps,
                (select count(*)::int from public.user_dish_lists where user_id = $1) as lists,
                (select count(*)::int from public.user_skip_terms where user_id = $1) as skip_terms,
                (select count(*)::int from public.user_version_choices where user_id = $1) as versions,
                (select array_agg(action || ':' || array_to_string(reasons, ',') order by position)
                   from public.swipe_actions where batch_id = $2 and undone_at is null) as answers`,
        [A, batchId],
      );
      return rows[0];
    }

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("writes the moves, chips, + Want to eat and the ingredient skip term in the Done call (AC-03-33, AC-03-34, 03 OQ6)", async () => {
      const batch = await answeredBatch(() => "wouldnt_order");
      const ids = batch.cards.map((c) => c.dishId);
      const state = await finishBatch(depsFor(asA), {
        batchId: batch.batchId,
        answers: [
          { position: 1, action: "crave" },
          { position: 2, action: "wouldnt_order", chips: ["too_spicy", "dont_show"] },
          { position: 3, action: "no_impression", wantToEat: true },
          { position: 4, action: "wouldnt_order", chips: ["has_avoided"], skipTerms: [{ term: "peanut", ingredient: "Peanuts" }] },
          // A skip term whose chip is off (cleared by a move) is not stored.
          { position: 5, action: "would_order", skipTerms: [{ term: "cilantro", ingredient: "Cilantro" }] },
        ],
      });
      expect(state.kind).toBe("applied");

      const answers = await db.query<{ position: number; action: string; reasons: string[] }>(
        `select position, action, reasons from public.swipe_actions
          where batch_id = $1 and undone_at is null and position <= 5 order by position`,
        [batch.batchId],
      );
      expect(answers.rows).toEqual([
        { position: 1, action: "crave", reasons: [] },
        { position: 2, action: "wouldnt_order", reasons: ["too_spicy", "dont_show"] },
        { position: 3, action: "no_impression", reasons: [] },
        { position: 4, action: "wouldnt_order", reasons: ["has_avoided"] },
        { position: 5, action: "would_order", reasons: [] },
      ]);

      // + Want to eat: one live Want to eat row for that dish, source swipe, every field set (CLAUDE.md spec rule 4).
      const lists = await db.query<{ list: string; dish_id: string; version_id: string; source: string; crave: boolean }>(
        `select list, dish_id, version_id, source, crave from public.user_dish_lists
          where user_id = $1 and list = 'want_to_eat' and removed_at is null`,
        [A],
      );
      expect(lists.rows).toEqual([{ list: "want_to_eat", dish_id: ids[2], version_id: expect.any(String), source: "swipe", crave: false }]);
      expect(lists.rows[0]!.version_id.length).toBeGreaterThan(0);

      const terms = await db.query<{ term: string }>("select term from public.user_skip_terms where user_id = $1", [A]);
      expect(terms.rows.map((r) => r.term)).toEqual(["peanut"]);

      // Don't show again keeps writing the Not for me (negative) signal; the other chips write none.
      const negatives = await db.query<{ dish_id: string }>(
        "select dish_id from public.user_signals where user_id = $1 and kind = 'negative'",
        [A],
      );
      expect(negatives.rows.map((r) => r.dish_id)).toEqual([ids[1]]);
    });

    it("Not the version I know: with the chip on at Done the version choice is stored and the dish keeps no answer (AC-12-05, default 2026-12-27)", async () => {
      const batch = await answeredBatch(() => "wouldnt_order");
      const picked = otherVersionOf(batch.cards[0]!.dishId);
      const dropped = otherVersionOf(batch.cards[1]!.dishId);
      const state = await finishBatch(depsFor(asA), {
        batchId: batch.batchId,
        answers: [
          { position: 1, action: "wouldnt_order", chips: ["other_version"], versionId: picked.dishId },
          // The chip was turned off before Done: the pick is not stored and the answer stays.
          { position: 2, action: "wouldnt_order", chips: [], versionId: dropped.dishId },
        ],
      });
      expect(state.kind).toBe("applied");

      const choices = await db.query<{ concept_id: string; version_id: string; undone: boolean }>(
        "select concept_id, version_id, undone_at is not null as undone from public.user_version_choices where user_id = $1",
        [A],
      );
      expect(choices.rows).toEqual([{ concept_id: picked.conceptId, version_id: picked.dishId, undone: false }]);

      const live = await db.query<{ position: number; action: string }>(
        "select position, action from public.swipe_actions where batch_id = $1 and undone_at is null and position <= 2 order by position",
        [batch.batchId],
      );
      expect(live.rows).toEqual([{ position: 2, action: "wouldnt_order" }]);
    });

    it("the database refuses a change to or into an I'm eating this now card, and writes nothing (03 open question 5)", async () => {
      const batch = await answeredBatch((p) => (p === 1 ? "eat" : "would_order"));
      const before = await written(batch.batchId);
      const fromEat = await rpc(asA, batch.batchId, [final(1, "crave")]);
      expect(fromEat.error).not.toBeNull();
      const intoEat = await rpc(asA, batch.batchId, [final(2, "eat")]);
      expect(intoEat.error).not.toBeNull();
      expect(await written(batch.batchId)).toEqual(before);
      expect(before.open).toBe(true);
    });

    it("the database refuses Done before every card is answered, and a final answer for a card not answered", async () => {
      const state = await getSwipeState(depsFor(asA));
      if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
      await recordSwipe(depsFor(asA), { batchId: state.batchId, position: 1, action: "crave", input: "button" });
      const early = await rpc(asA, state.batchId, [final(1, "crave")]);
      expect(early.error).not.toBeNull();
      expect((await written(state.batchId)).open).toBe(true);
    });

    it("the database stores no chip extra the pile does not carry: skip terms without has_avoided, a version without other_version, Want to eat off No impression", async () => {
      const batch = await answeredBatch(() => "wouldnt_order");
      const other = otherVersionOf(batch.cards[0]!.dishId);
      const res = await rpc(asA, batch.batchId, [
        final(1, "wouldnt_order", { reasons: ["too_spicy"], skip_terms: [{ term: "peanut", ingredient: "Peanuts" }] }),
        final(2, "wouldnt_order", { version_choice: { concept_id: other.conceptId, version_id: other.dishId } }),
        final(3, "crave", { want_to_eat: true }),
      ]);
      expect(res.error).toBeNull();
      const after = await written(batch.batchId);
      expect(after).toMatchObject({ open: false, lists: 0, skip_terms: 0, versions: 0 });
    });

    it("Done is all or nothing: a failing signal leaves moves, lists, skip terms and version choices unwritten (AC-03-17)", async () => {
      const batch = await answeredBatch(() => "wouldnt_order");
      const other = otherVersionOf(batch.cards[0]!.dishId);
      const before = await written(batch.batchId);
      const good = { id: crypto.randomUUID(), kind: "negative", dish_id: batch.cards[1]!.dishId, source: "swipe", created_at: new Date().toISOString() };
      const bad = { ...good, id: crypto.randomUUID(), dish_id: "not a dish id!" };
      const res = await rpc(
        asA,
        batch.batchId,
        [
          final(1, "wouldnt_order", { reasons: ["other_version"], version_choice: { concept_id: other.conceptId, version_id: other.dishId } }),
          final(2, "wouldnt_order", { reasons: ["dont_show", "has_avoided"], skip_terms: [{ term: "peanut", ingredient: "Peanuts" }] }),
          final(3, "no_impression", { want_to_eat: true }),
          final(4, "crave"),
        ],
        [good, bad],
      );
      expect(res.error).not.toBeNull();
      expect(await written(batch.batchId)).toEqual(before);

      // A chip on a pile that does not carry it breaks the table check: refused, nothing written.
      const chipOff = await rpc(asA, batch.batchId, [final(1, "crave", { reasons: ["too_spicy"] }), final(3, "no_impression", { want_to_eat: true })]);
      expect(chipOff.error).not.toBeNull();
      expect(await written(batch.batchId)).toEqual(before);
    });

    it("a second Done, another user's Done and an anonymous call write nothing", async () => {
      const batch = await answeredBatch(() => "no_impression");
      const asBCall = await rpc(asB, batch.batchId, [final(1, "no_impression", { want_to_eat: true })]);
      expect(asBCall.data).toBeNull();
      const anon = await rpc(apiClient(), batch.batchId, []);
      expect(anon.error).not.toBeNull();
      expect((await written(batch.batchId)).open).toBe(true);

      const first = await rpc(asA, batch.batchId, [final(1, "no_impression", { want_to_eat: true })]);
      expect(first.error).toBeNull();
      expect(first.data).not.toBeNull();
      const after = await written(batch.batchId);
      const second = await rpc(asA, batch.batchId, [final(2, "no_impression", { want_to_eat: true })]);
      expect(second.error).toBeNull();
      expect(second.data).toBeNull();
      expect(await written(batch.batchId)).toEqual(after);
      expect(after.lists).toBe(1);
    });
  });
});
