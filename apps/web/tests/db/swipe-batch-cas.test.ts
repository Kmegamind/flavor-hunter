/**
 * Issue #356 on the local Supabase stack, as signed-in users (row level security applies):
 * - AC-01-27: the Swipe store's card-list write is compare-and-set. `setBatchCards(batchId, next, expected)` updates
 *   `swipe_batches.dish_ids` only while the stored list is still exactly `expected` (the list the caller read), and
 *   otherwise changes nothing and answers null, so two near-simultaneous writers never overwrite each other (coordinator
 *   default: a conditional PostgREST update in app code, no migration).
 * - AC-03-39: `hasUndoneAction(batchId, position)` answers whether the batch has an undone swipe at that position, for
 *   the caller's own rows only (another user's batch reads as none).
 * The pure half is src/server/swipe/swipe-engine.test.ts and swipe.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import type { StoredBatch, SwipeStore } from "../../src/server/swipe/swipe";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;

const TEN = Array.from({ length: 10 }, (_, i) => `FHTEST-CAS-${i}/ref`);
const R1 = "FHTEST-CAS-R1/ref";
const R2 = "FHTEST-CAS-R2/ref";

/** The pinned interface (issue #356): `expected` is the card list the caller read. */
type CasStore = SwipeStore & {
  setBatchCards(batchId: string, dishIds: readonly string[], expected: readonly string[]): Promise<StoredBatch | null>;
  hasUndoneAction(batchId: string, position: number): Promise<boolean>;
};
const cas = (store: SwipeStore) => store as CasStore;

describe("swipe batch compare-and-set and undone lookup (issue #356)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = () => db.query("delete from public.swipe_batches where user_id = any ($1::uuid[])", [[A, B]]);
    const storedList = async (batchId: string) =>
      (await db.query<{ dish_ids: string[] }>("select dish_ids from public.swipe_batches where id = $1", [batchId])).rows[0]
        ?.dish_ids;

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("AC-01-27: a write with the list it read succeeds; a second writer holding the old list changes nothing", async () => {
      const store = cas(supabaseSwipeStore(asA, A));
      const batch = (await store.createBatch(TEN))!;
      expect(batch).not.toBeNull();

      // Writer 1 read TEN and appends R1: the stored list is still TEN, so it is written.
      const first = await store.setBatchCards(batch.id, [...TEN, R1], TEN);
      expect(first?.dishIds).toEqual([...TEN, R1]);

      // Writer 2 also read TEN and appends R2: the list moved on, so nothing is written and the answer is null.
      const second = await store.setBatchCards(batch.id, [...TEN, R2], TEN);
      expect(second).toBeNull();
      expect(await storedList(batch.id)).toEqual([...TEN, R1]);

      // Read again and retried with the current list: both cards are kept, none twice.
      const retried = await store.setBatchCards(batch.id, [...TEN, R1, R2], [...TEN, R1]);
      expect(retried?.dishIds).toEqual([...TEN, R1, R2]);
      expect(await storedList(batch.id)).toEqual([...TEN, R1, R2]);
    });

    it("AC-01-27: the list must match exactly (order and length), not only contain the same cards", async () => {
      const store = cas(supabaseSwipeStore(asA, A));
      const batch = (await store.createBatch(TEN))!;
      expect(await store.setBatchCards(batch.id, [...TEN, R1], [...TEN].reverse())).toBeNull();
      expect(await store.setBatchCards(batch.id, [...TEN, R1], TEN.slice(0, 9))).toBeNull();
      expect(await storedList(batch.id)).toEqual(TEN);
    });

    it("AC-01-27: user B cannot write user A's card list, even with the right expected list", async () => {
      const batch = (await cas(supabaseSwipeStore(asA, A)).createBatch(TEN))!;
      const asOther = cas(supabaseSwipeStore(asB, B));
      expect(await asOther.setBatchCards(batch.id, [...TEN, R1], TEN)).toBeNull();
      expect(await storedList(batch.id)).toEqual(TEN);
    });

    it("AC-03-39: hasUndoneAction is true only at a position whose swipe was undone, and only for the owner", async () => {
      const store = cas(supabaseSwipeStore(asA, A));
      const batch = (await store.createBatch(TEN))!;
      const one = await store.insertAction(batch.id, {
        position: 1,
        dishId: TEN[0]!,
        versionId: TEN[0]!,
        action: "would_order",
        input: "button",
      });
      expect(one).not.toBeNull();
      await store.insertAction(batch.id, { position: 2, dishId: TEN[1]!, versionId: TEN[1]!, action: "crave", input: "button" });
      expect(await store.hasUndoneAction(batch.id, 2)).toBe(false);

      const two = (await store.liveActions(batch.id)).find((a) => a.position === 2)!;
      expect(await store.undoAction(two.id)).toBe(true);

      expect(await store.hasUndoneAction(batch.id, 2)).toBe(true);
      // Position 1 has a live swipe and no undone one; position 3 never had a swipe.
      expect(await store.hasUndoneAction(batch.id, 1)).toBe(false);
      expect(await store.hasUndoneAction(batch.id, 3)).toBe(false);
      // Row level security: user B reads nothing of A's batch.
      expect(await cas(supabaseSwipeStore(asB, B)).hasUndoneAction(batch.id, 2)).toBe(false);
    });
  });
});
