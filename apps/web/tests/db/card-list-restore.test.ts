/**
 * Issue #339 (AC-04-11, AC-11-58, PRD rule 4): when Not for me fails after it ended the dish's Liked / Want to eat row
 * as `move`, `supabaseCardListStore(client).restore(userId, rowId)` puts that same row back.
 *
 *   - a row ended as `move` comes back live with the same id (`removed_at` and `removal_reason` both null);
 *   - a row ended for another reason (`remove`, `undo`), a live row, or another user's row (RLS) is not touched;
 *   - refused while another row of the same version is live (the one-live-row index); the live row is unchanged.
 *
 * Runs against the local Supabase stack as the signed-in user; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 * Synthetic ids only (`FHTEST-CLR-...`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { supabaseCardListStore } from "../../src/server/signals/card-signals-deps";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const d = (n: number) => `FHTEST-CLR-${n}/ref`;

describe("supabaseCardListStore.restore (#339, AC-04-11)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    const clear = () =>
      db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-CLR-%'", [
        [A, B],
      ]);
    const insertRow = async (
      dish: string,
      list: "liked" | "want_to_eat" | "not_for_me",
      removedAt: string | null,
      reason: string | null,
      user: string = A,
    ) =>
      (
        await db.query<{ id: string }>(
          `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason)
           values ($1, $2, $3, $3, 'card', '2026-12-20T10:00:00Z', $4, $5) returning id`,
          [user, list, dish, removedAt, reason],
        )
      ).rows[0]!.id;
    const rowOf = async (id: string) =>
      (
        await db.query<{ id: string; user_id: string; removed_at: Date | null; removal_reason: string | null }>(
          "select id, user_id, removed_at, removal_reason from public.user_dish_lists where id = $1",
          [id],
        )
      ).rows[0];

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
      await clear();
    });
    beforeEach(async () => {
      await clear();
    });
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it.each(["liked", "want_to_eat"] as const)(
      "a %s row ended as move comes back live with the same id",
      async (list) => {
        const id = await insertRow(d(1), list, "2026-12-20T11:00:00Z", "move");
        expect(await supabaseCardListStore(asA).restore(A, id)).toBe(true);
        const row = await rowOf(id);
        expect(row, "the restored row must be the same row (same id)").toBeDefined();
        expect(row!.removed_at).toBeNull();
        expect(row!.removal_reason).toBeNull();
        const live = await db.query(
          "select id from public.user_dish_lists where user_id = $1 and version_id = $2 and removed_at is null",
          [A, d(1)],
        );
        expect(live.rows.map((r) => r.id)).toEqual([id]);
      },
    );

    it.each(["remove", "undo"] as const)("a row ended as %s is not touched", async (reason) => {
      const id = await insertRow(d(2), "liked", "2026-12-20T11:00:00Z", reason);
      expect(await supabaseCardListStore(asA).restore(A, id)).toBe(false);
      const row = await rowOf(id);
      expect(row!.removed_at).not.toBeNull();
      expect(row!.removal_reason).toBe(reason);
    });

    it("a live row is not touched", async () => {
      const id = await insertRow(d(3), "liked", null, null);
      expect(await supabaseCardListStore(asA).restore(A, id)).toBe(false);
      const row = await rowOf(id);
      expect(row!.removed_at).toBeNull();
      expect(row!.removal_reason).toBeNull();
    });

    it("another user's row ended as move is not touched (RLS), whichever user id is passed", async () => {
      const id = await insertRow(d(4), "liked", "2026-12-20T11:00:00Z", "move", B);
      const store = supabaseCardListStore(asA);
      expect(await store.restore(A, id)).toBe(false);
      expect(await store.restore(B, id)).toBe(false);
      const row = await rowOf(id);
      expect(row!.user_id).toBe(B);
      expect(row!.removed_at).not.toBeNull();
      expect(row!.removal_reason).toBe("move");
    });

    it("is refused while another row of the same version is live; both rows are unchanged", async () => {
      const moved = await insertRow(d(5), "liked", "2026-12-20T11:00:00Z", "move");
      const live = await insertRow(d(5), "not_for_me", null, null);
      let outcome: unknown;
      try {
        outcome = await supabaseCardListStore(asA).restore(A, moved);
      } catch (err) {
        outcome = err;
      }
      // Refused: either an error (the one-live-row index) or false; never two live rows.
      expect(outcome === false || outcome instanceof Error, `restore answered ${String(outcome)}`).toBe(true);
      const movedRow = await rowOf(moved);
      expect(movedRow!.removed_at).not.toBeNull();
      expect(movedRow!.removal_reason).toBe("move");
      const liveRow = await rowOf(live);
      expect(liveRow!.removed_at).toBeNull();
    });
  });
});
