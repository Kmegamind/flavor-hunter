/**
 * #358 round 2 (AC-02-44 [safety], PRD rule 4; review-correctness High): a Today card's Not for me Undo whose first
 * request set `user_signals.undone_at` but whose list step (`undo_not_for_me_list`) failed answered 503. The retry
 * (answered as already undone) must finish the list step on the real stores: the card's Not for me row ends as `undo`
 * and the Liked row it moved off is live again; no second `card_signal_undone` event. When a newer live Not for me
 * signal stands for the dish, the retry leaves the Not for me row live.
 *
 * Runs `undoCardSignal` with the production signal and list stores as the signed-in user; only the first
 * `undoNotForMe` call is made to throw in app code (the RPC timing out). No slot or session is passed, so no restored
 * pick is built (the eligibility re-check is covered in the unit tests). Proposed store method:
 * `CardSignalStore.liveChip(userId, versionId, chip)`; a rename goes through a test change request.
 *
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 * Synthetic ids only (`FHTEST-NFR-...`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { undoCardSignal, type CardSignalDeps } from "../../src/server/signals/card-signals";
import { supabaseCardListStore, supabaseCardSignalStore } from "../../src/server/signals/card-signals-deps";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const DISH = "FHTEST-NFR-1/ref";

describe("a half-landed Not for me Undo is finished by the retry on the real stores (#358 round 2, AC-02-44)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = async () => {
      await db.query(
        "update public.user_dish_lists set moved_from = null where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-NFR-%'",
        [[A, B]],
      );
      await db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-NFR-%'", [
        [A, B],
      ]);
      await db.query("delete from public.user_signals where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-NFR-%'", [
        [A, B],
      ]);
    };

    /** The state a sent Not for me leaves: a Liked row moved to a card Not for me row, and the live dont_show signal. */
    async function sentNotForMe(client: SupabaseClient, user: string) {
      await db.query(
        "insert into public.user_dish_lists (user_id, list, dish_id, version_id, source) values ($1, 'liked', $2, $2, 'card')",
        [user, DISH],
      );
      const lists = supabaseCardListStore(client);
      const written = await lists.notForMe(user, { dishId: DISH, versionId: DISH });
      const signal = await supabaseCardSignalStore(client).record(user, {
        kind: "wouldnt_order",
        dishId: DISH,
        versionId: DISH,
        chip: "dont_show",
        source: "card",
      } as never);
      return { signalId: signal.id, notForMeId: written.notForMeId! };
    }

    /** Production deps as `user`, with `undoNotForMe` throwing on its first `failures` calls. */
    function deps(client: SupabaseClient, failures = 1) {
      const lists = supabaseCardListStore(client);
      const calls: string[] = [];
      const events: { event_name: string }[] = [];
      const d = {
        signals: supabaseCardSignalStore(client),
        lists: {
          ...lists,
          async undoNotForMe(userId: string, id: string) {
            calls.push(id);
            if (calls.length <= failures) throw new Error("undo_not_for_me_list timed out");
            return lists.undoNotForMe(userId, id);
          },
        },
        events: {
          lastEvent: async () => null,
          async insert(row: { event_name: string }) {
            events.push(row);
          },
        },
        warn: () => {},
      } as unknown as CardSignalDeps;
      return { deps: d, calls, events };
    }

    const listRows = async (user: string = A) =>
      (
        await db.query<{ id: string; list: string; removed_at: Date | null; removal_reason: string | null }>(
          "select id, list, removed_at, removal_reason from public.user_dish_lists where user_id = $1 and version_id = $2 order by created_at, id",
          [user, DISH],
        )
      ).rows;

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
      asB = await signedInClient("B");
    });
    beforeEach(clear);
    afterAll(async () => {
      if (!db) return;
      await clear();
      await db.end();
    });

    it("the first Undo's list step fails; the retry answers alreadyUndone, ends the Not for me row as undo and the Liked row is live again", async () => {
      const { signalId, notForMeId } = await sentNotForMe(asA, A);
      const run = deps(asA);
      await expect(undoCardSignal(A, signalId, run.deps)).rejects.toThrow(/timed out/);
      expect((await listRows()).filter((r) => r.removed_at === null).map((r) => r.list), "half landed").toEqual(["not_for_me"]);

      const retry = await undoCardSignal(A, signalId, run.deps);
      expect(retry).toMatchObject({ signalId, alreadyUndone: true });
      expect(run.calls, "the retry finishes the list step").toEqual([notForMeId, notForMeId]);
      const rows = await listRows();
      expect(rows.find((r) => r.id === notForMeId)).toMatchObject({ removal_reason: "undo" });
      expect(rows.filter((r) => r.removed_at === null).map((r) => r.list)).toEqual(["liked"]);
      const undoneEvents = run.events.filter((e) => e.event_name === "card_signal_undone");
      expect(undoneEvents, "one undo event, from the first request").toHaveLength(1);
    });

    it("a newer live Not for me signal stands: the retry leaves the Not for me row live (liveChip on user_signals)", async () => {
      const { signalId, notForMeId } = await sentNotForMe(asA, A);
      const run = deps(asA);
      await expect(undoCardSignal(A, signalId, run.deps)).rejects.toThrow(/timed out/);
      await supabaseCardSignalStore(asA).record(A, {
        kind: "wouldnt_order",
        dishId: DISH,
        versionId: DISH,
        chip: "dont_show",
        source: "card",
      } as never);
      const retry = await undoCardSignal(A, signalId, run.deps);
      expect(retry).toMatchObject({ signalId, alreadyUndone: true });
      expect(run.calls).toEqual([notForMeId]);
      expect((await listRows()).filter((r) => r.removed_at === null).map((r) => r.id)).toEqual([notForMeId]);
    });

    it("liveChip reads only the caller's own live signals: B's live Not for me on the same dish never counts for A", async () => {
      const store = supabaseCardSignalStore(asA) as unknown as {
        liveChip(userId: string, versionId: string, chip: string): Promise<boolean>;
      };
      expect(typeof store.liveChip, "CardSignalStore.liveChip").toBe("function");
      await sentNotForMe(asB, B);
      expect(await store.liveChip(A, DISH, "dont_show")).toBe(false);
      const { signalId } = await sentNotForMe(asA, A);
      expect(await store.liveChip(A, DISH, "dont_show")).toBe(true);
      await supabaseCardSignalStore(asA).undo(A, signalId);
      expect(await store.liveChip(A, DISH, "dont_show")).toBe(false);
    });
  });
});
