/**
 * Issue #266 wiring note (from the #242 / #243 / #244 reviews): an old "Not for me" feedback answer down-ranks the
 * dish; it never hides it. An old Today card "Not for me" (`user_signals` source `card`, kind `negative`), an old Swipe
 * Nope (source `swipe`; owner answer Q1, 2026-12-25, #266 round 5) and a live Not for me list row (`user_dish_lists`,
 * Don't show again) are Not for me
 * (docs/features/11-data-model.md AC-11-48 table; 12 AC-12-04, AC-12-05, AC-12-12; 05 AC-05-30; 07 AC-07-13).
 *
 * `getUserRules` builds the `notForMe` list that the shared eligibility function (07) hides on every surface, so this
 * is where "down-rank, not hide" is decided for Swipe and Today. Today every live `negative` signal, whatever its
 * source, lands in `notForMe`: that is the gap this file pins down.
 *
 * Runs against the local Supabase stack as a signed-in user; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 * Dish ids are synthetic (`FHT-...`); no row of any real catalog or user.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { getUserRules } from "../../src/server/repos/onboarding";
import { recordSignal, undoSignal } from "../../src/server/signals/signals";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const TABLES = ["user_signals", "user_dish_lists", "user_rules", "user_heat", "user_skip_terms"];

const NOPED = "FHT-NOPE-001/ref";
const FEEDBACK_NO = "FHT-FBNO-001/ref";
const CARD_NO = "FHT-CARD-001/ref";
const LISTED_NO = "FHT-LIST-001/ref";
const LIST_REMOVED = "FHT-LIST-002/ref";

describe("Not for me in the user's rules (AC-11-48, AC-12-12; issue #266)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    async function clear() {
      for (const t of TABLES) await db.query(`delete from public.${t} where user_id = $1::uuid`, [A]);
    }

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    // #266 round 5, owner answer Q1 (2026-12-25; AC-11-48 as updated): an old Swipe Nope reads as Wouldn't order +
    // Don't show again (the #247 mapping), so it is Not for me like a live list row; undone, it is gone (PRD rule 4).
    it("an old Swipe Nope (negative signal, source swipe) is Not for me, like a list row; undone, it is gone", async () => {
      const live = await recordSignal(asA, A, { kind: "negative", dishId: NOPED, source: "swipe" });
      expect((await getUserRules(asA, A)).notForMe).toContain(NOPED);
      await undoSignal(asA, A, live.id);
      expect((await getUserRules(asA, A)).notForMe).not.toContain(NOPED);
    });

    it("an old Not for me feedback answer (negative signal, source feedback) is not Not for me: it down-ranks only", async () => {
      await recordSignal(asA, A, { kind: "negative", dishId: FEEDBACK_NO, source: "feedback" });
      expect((await getUserRules(asA, A)).notForMe).not.toContain(FEEDBACK_NO);
    });

    it("an old Today card Not for me (negative signal, source card) stays Not for me; undone, it is gone", async () => {
      const live = await recordSignal(asA, A, { kind: "negative", dishId: CARD_NO, source: "card" });
      expect((await getUserRules(asA, A)).notForMe).toEqual([CARD_NO]);
      await undoSignal(asA, A, live.id);
      expect((await getUserRules(asA, A)).notForMe).toEqual([]);
    });

    it("a live Not for me list row is Not for me; a removed one is not (AC-05-30, PRD rule 4)", async () => {
      // A bulk insert sends every column for every row, so both rows carry created_at (a missing one would be null).
      const { error } = await asA.from("user_dish_lists").insert([
        {
          user_id: A,
          list: "not_for_me",
          dish_id: LISTED_NO,
          version_id: LISTED_NO,
          source: "card",
          created_at: "2026-12-20T10:00:00.000Z",
          removed_at: null,
          removal_reason: null,
        },
        {
          user_id: A,
          list: "not_for_me",
          dish_id: LIST_REMOVED,
          version_id: LIST_REMOVED,
          source: "card",
          created_at: "2026-12-20T10:00:00.000Z",
          removed_at: "2026-12-20T11:00:00.000Z",
          // #311 (AC-11-58): a removed row carries its reason.
          removal_reason: "remove",
        },
      ]);
      expect(error).toBeNull();
      const notForMe = (await getUserRules(asA, A)).notForMe;
      expect(notForMe).toContain(LISTED_NO);
      expect(notForMe).not.toContain(LIST_REMOVED);
    });

    // #266 round 6 (TCR from d78beba; owner answer Q1, AC-11-48): the old Swipe Nope is Not for me too; only the old
    // feedback answer is not.
    it("all four together: exactly the old Nope, the card and the list dish are Not for me", async () => {
      await recordSignal(asA, A, { kind: "negative", dishId: NOPED, source: "swipe" });
      await recordSignal(asA, A, { kind: "negative", dishId: FEEDBACK_NO, source: "feedback" });
      await recordSignal(asA, A, { kind: "negative", dishId: CARD_NO, source: "card" });
      const { error } = await asA
        .from("user_dish_lists")
        .insert({ user_id: A, list: "not_for_me", dish_id: LISTED_NO, version_id: LISTED_NO, source: "card" });
      expect(error).toBeNull();
      expect([...(await getUserRules(asA, A)).notForMe].sort()).toEqual([NOPED, CARD_NO, LISTED_NO].sort());
    });
  });
});
