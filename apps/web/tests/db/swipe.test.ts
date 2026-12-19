/**
 * Issue #72: the Swipe batch service (src/server/swipe/) on the local Supabase stack, as signed-in user A (row level
 * security applies): resume at the same card (AC-03-05), undo only within a batch that is not applied (AC-03-13,
 * AC-03-14), and apply in one transaction through public.apply_swipe_batch (AC-03-17). The catalog is an in-memory
 * snapshot (the real catalog tables are tested elsewhere); every user row lives in the real tables.
 * The pure half is src/server/swipe/swipe.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish } from "../../src/engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import type { Dish, MealRole } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import { getSwipeState, recordSwipe, undoLastSwipe, type SwipeDeps } from "../../src/server/swipe/swipe";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const TABLES = ["swipe_batches", "user_signals", "taste_profile_snapshots", "app_events"];

const ROLES: MealRole[] = ["main", "main", "main", "main", "main", "main", "snack", "side", "dessert", "dessert"];
// Made-up two-letter codes, one per dish, so the spacing rule never drops a card.
const DISHES: Dish[] = ([...ROLES, "main", "main"] as MealRole[]).map((mealRole, i) =>
  makeDish({
    dishId: `FHTEST-SWIPE-${i}/ref`,
    conceptId: `FHTEST-SWIPE-${i}`,
    countryCode: `X${String.fromCharCode(65 + i)}`,
    mealRole,
  }),
);
const CATALOG: CatalogSnapshot = {
  engineVersion: "fh-swipe-test-v1",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes: DISHES,
  dishById: new Map(DISHES.map((d) => [d.dishId, d])),
  regionPriors: [],
  loadMs: 1,
};

function depsFor(client: SupabaseClient): SwipeDeps {
  const catalog = async () => CATALOG;
  return {
    eligibility: supabaseEligibilityDeps(client, catalog),
    catalog,
    store: (userId) => supabaseSwipeStore(client, userId),
    profileStore: (userId) => supabaseProfileStore(client, userId),
    warn: () => {},
  };
}

describe("swipe batch service", () => {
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

    async function startedBatch() {
      const state = await getSwipeState(depsFor(asA));
      if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
      return state;
    }

    async function swipeAllButLast(batchId: string, total: number) {
      for (let p = 1; p < total; p += 1) {
        await recordSwipe(depsFor(asA), { batchId, position: p, action: p % 2 ? "want" : "nope", input: "button" });
      }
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

    it("resumes the batch at the same card with earlier swipes kept (AC-03-05, AC-03-11)", async () => {
      const first = await startedBatch();
      expect(first.total).toBe(10);
      await recordSwipe(depsFor(asA), { batchId: first.batchId, position: 1, action: "want", input: "gesture" });
      await recordSwipe(depsFor(asA), { batchId: first.batchId, position: 2, action: "curious", input: "button" });

      // A new request (the user came back): same batch, same order, two cards done.
      const resumed = await getSwipeState(depsFor(await signedInClient("A")));
      expect(resumed.kind === "batch" && resumed.batchId).toBe(first.batchId);
      if (resumed.kind !== "batch") return;
      expect(resumed.swiped).toBe(2);
      expect(resumed.cards.map((c) => c.dishId)).toEqual(first.cards.map((c) => c.dishId));

      // Pending: nothing reached the profile yet.
      const { rows } = await db.query("select count(*)::int as n from public.user_signals where user_id = $1", [A]);
      expect(rows[0].n).toBe(0);
      const events = await db.query<{ event_name: string }>(
        "select event_name from public.app_events where user_id = $1 and event_name like 'swipe_%' order by server_ts",
        [A],
      );
      expect(events.rows.map((r) => r.event_name)).toEqual(["swipe_batch_started", "swipe_action", "swipe_action"]);
    });

    it("undoes the last swipe of the batch in progress, keeping the row (AC-03-13)", async () => {
      const batch = await startedBatch();
      await recordSwipe(depsFor(asA), { batchId: batch.batchId, position: 1, action: "nope", input: "button" });
      const after = await undoLastSwipe(depsFor(asA), { batchId: batch.batchId });
      expect(after.kind === "batch" && after.swiped).toBe(0);
      const { rows } = await db.query<{ undone: boolean }>(
        "select undone_at is not null as undone from public.swipe_actions where batch_id = $1",
        [batch.batchId],
      );
      expect(rows).toEqual([{ undone: true }]);
    });

    it("applies at the last card in one update, and undo cannot reach into it afterwards (AC-03-14, AC-03-17)", async () => {
      const batch = await startedBatch();
      await swipeAllButLast(batch.batchId, batch.total);
      const done = await recordSwipe(depsFor(asA), { batchId: batch.batchId, position: 10, action: "curious", input: "keyboard" });
      expect(done.kind).toBe("applied");
      if (done.kind !== "applied") return;

      const signals = await db.query<{ id: string; kind: string; source: string }>(
        "select id, kind, source from public.user_signals where user_id = $1",
        [A],
      );
      // Positions 1..9 alternate want / nope; card 10 is Curious (no signal).
      expect(signals.rows).toHaveLength(9);
      expect(signals.rows.filter((s) => s.kind === "positive")).toHaveLength(5);
      const snap = await db.query<{ id: string; trigger: string; applied: string[] }>(
        `select id, trigger, array(select jsonb_array_elements_text(snapshot -> 'appliedSignalIds')) as applied
           from public.taste_profile_snapshots where user_id = $1`,
        [A],
      );
      expect(snap.rows).toHaveLength(1);
      expect(snap.rows[0]!.id).toBe(done.refresh.snapshotId);
      expect(snap.rows[0]!.trigger).toBe("swipe");
      expect([...snap.rows[0]!.applied].sort()).toEqual(signals.rows.map((s) => s.id).sort());
      const completed = await db.query("select completed_at from public.swipe_batches where id = $1", [batch.batchId]);
      expect(completed.rows[0].completed_at).not.toBeNull();

      // Undo through the service, and straight through the Data API, cannot touch the applied batch.
      await expect(undoLastSwipe(depsFor(asA), { batchId: batch.batchId })).rejects.toMatchObject({ code: "stale" });
      const direct = await asA
        .from("swipe_actions")
        .update({ undone_at: new Date().toISOString() })
        .eq("batch_id", batch.batchId)
        .select("id");
      expect(direct.error?.code).toBe("55000");
      const insert = await asA
        .from("swipe_actions")
        .insert({ user_id: A, batch_id: batch.batchId, position: 10, dish_id: DISHES[0]!.dishId, action: "nope", input: "button" });
      expect(insert.error?.code).toBe("55000");
      const live = await db.query("select count(*)::int as n from public.swipe_actions where batch_id = $1 and undone_at is null", [
        batch.batchId,
      ]);
      expect(live.rows[0].n).toBe(10);

      // A second apply is a no-op.
      const again = await asA.rpc("apply_swipe_batch", {
        p_batch_id: batch.batchId,
        p_signals: [],
        p_snapshot: {},
        p_engine_version: "x",
      });
      expect(again.error).toBeNull();
      expect(again.data).toBeNull();
    });

    it("apply is atomic: a failing apply writes nothing and leaves the batch open", async () => {
      const batch = await startedBatch();
      await swipeAllButLast(batch.batchId, batch.total);
      const good = { id: crypto.randomUUID(), kind: "positive", dish_id: DISHES[0]!.dishId, source: "swipe", created_at: new Date().toISOString() };
      const counts = async () => {
        const { rows } = await db.query<{ signals: number; snaps: number; open: boolean }>(
          `select (select count(*)::int from public.user_signals where user_id = $1) as signals,
                  (select count(*)::int from public.taste_profile_snapshots where user_id = $1) as snaps,
                  (select completed_at is null from public.swipe_batches where id = $2) as open`,
          [A, batch.batchId],
        );
        return rows[0];
      };

      // Card 10 is not swiped yet.
      const early = await asA.rpc("apply_swipe_batch", { p_batch_id: batch.batchId, p_signals: [good], p_snapshot: {}, p_engine_version: "x" });
      expect(early.error).not.toBeNull();
      expect(await counts()).toEqual({ signals: 0, snaps: 0, open: true });

      await asA
        .from("swipe_actions")
        .insert({ user_id: A, batch_id: batch.batchId, position: 10, dish_id: batch.cards[9]!.dishId, action: "nope", input: "button" });

      // The last signal breaks a table check (bad dish id) after the batch row and the first signal were written.
      const bad = { ...good, id: crypto.randomUUID(), dish_id: "not a dish id!" };
      const failed = await asA.rpc("apply_swipe_batch", {
        p_batch_id: batch.batchId,
        p_signals: [good, bad],
        p_snapshot: {},
        p_engine_version: "x",
      });
      expect(failed.error).not.toBeNull();
      expect(await counts()).toEqual({ signals: 0, snaps: 0, open: true });

      // A kind a batch never writes is refused too.
      const neutral = await asA.rpc("apply_swipe_batch", {
        p_batch_id: batch.batchId,
        p_signals: [{ ...good, kind: "neutral" }],
        p_snapshot: {},
        p_engine_version: "x",
      });
      expect(neutral.error).not.toBeNull();
      expect(await counts()).toEqual({ signals: 0, snaps: 0, open: true });

      // The next visit applies it.
      const retried = await getSwipeState(depsFor(asA));
      expect(retried.kind).toBe("applied");
      expect((await counts())?.open).toBe(false);
    });

    it("another user cannot apply, swipe or undo in A's batch", async () => {
      const batch = await startedBatch();
      await swipeAllButLast(batch.batchId, batch.total);
      const res = await asB.rpc("apply_swipe_batch", { p_batch_id: batch.batchId, p_signals: [], p_snapshot: {}, p_engine_version: "x" });
      expect(res.data).toBeNull();
      await expect(recordSwipe(depsFor(asB), { batchId: batch.batchId, position: 10, action: "nope", input: "button" })).rejects.toMatchObject({
        code: "stale",
      });
      await expect(undoLastSwipe(depsFor(asB), { batchId: batch.batchId })).rejects.toMatchObject({ code: "stale" });
      const { rows } = await db.query<{ open: boolean; live: number }>(
        `select completed_at is null as open,
                (select count(*)::int from public.swipe_actions where batch_id = $1 and undone_at is null) as live
           from public.swipe_batches where id = $1`,
        [batch.batchId],
      );
      expect(rows[0]).toEqual({ open: true, live: 9 });
    });

    it("refuses anonymous callers", async () => {
      const { apiClient } = await import("./helpers");
      const res = await apiClient().rpc("apply_swipe_batch", { p_batch_id: crypto.randomUUID(), p_signals: [], p_snapshot: {}, p_engine_version: "x" });
      expect(res.error).not.toBeNull();
    });
  });
});
