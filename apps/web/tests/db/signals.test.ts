/**
 * Issue #32: the signals repository (src/server/signals/) against public.user_signals, through the Data API as a
 * signed-in user (row level security applies): record, undo (sets undone_at, never deletes), list (leaves undone
 * signals out). Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { listSignals, recordSignal, recordSignals, undoSignal } from "../../src/server/signals/signals";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const RAMEN = "EA-JP-044/ref";
const MAPO = "EA-CN-112/ref";

describe("signals repository", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = () => db.query("delete from public.user_signals where user_id = any ($1::uuid[])", [[A, B]]);

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("records a signal and returns it as the engine's ProfileSignal", async () => {
      const s = await recordSignal(asA, A, { kind: "too_much", dishId: MAPO, dimension: "chili_heat", source: "card" });
      expect(s).toMatchObject({ kind: "too_much", dishId: MAPO, dimension: "chili_heat", source: "card", undoneAt: null });
      expect(new Date(s.createdAt).toISOString()).toBe(s.createdAt);

      const { rows } = await db.query("select user_id, kind, dish_id, dimension, source from public.user_signals");
      expect(rows).toEqual([{ user_id: A, kind: "too_much", dish_id: MAPO, dimension: "chili_heat", source: "card" }]);
    });

    it("undo sets undone_at and keeps the row; list leaves the undone signal out", async () => {
      const keep = await recordSignal(asA, A, { kind: "positive", dishId: RAMEN, source: "swipe" });
      const undo = await recordSignal(asA, A, { kind: "negative", dishId: MAPO, source: "card" });

      const undone = await undoSignal(asA, A, undo.id);
      expect(undone?.id).toBe(undo.id);
      expect(undone?.undoneAt).not.toBeNull();
      expect(Date.parse(undone!.undoneAt!)).toBeGreaterThanOrEqual(Date.parse(undo.createdAt));

      const { rows } = await db.query<{ id: string; undone_at: Date | null }>(
        "select id, undone_at from public.user_signals where user_id = $1",
        [A],
      );
      expect(rows).toHaveLength(2); // never deleted
      expect(rows.find((r) => r.id === undo.id)?.undone_at).not.toBeNull();

      expect((await listSignals(asA, A)).map((s) => s.id)).toEqual([keep.id]);
      const all = await listSignals(asA, A, { includeUndone: true });
      expect(all.map((s) => s.id).sort()).toEqual([keep.id, undo.id].sort());
    });

    it("a second undo is a no-op and keeps the first undone_at", async () => {
      const s = await recordSignal(asA, A, { kind: "negative", dishId: MAPO, source: "feedback" });
      const first = await undoSignal(asA, A, s.id);
      expect(await undoSignal(asA, A, s.id)).toBeNull();
      const [again] = await listSignals(asA, A, { includeUndone: true });
      expect(again.undoneAt).toBe(first!.undoneAt);
    });

    it("lists newest first and filters by kind and dish", async () => {
      const [a, b, c] = await recordSignals(asA, A, [
        { kind: "negative", dishId: RAMEN, source: "card" },
        { kind: "positive", dishId: MAPO, source: "swipe" },
        { kind: "negative", dishId: MAPO, source: "feedback" },
      ]);
      await db.query(
        `update public.user_signals set created_at = v.ts
           from (values ($1::uuid, '2026-12-18T10:00:00Z'::timestamptz), ($2::uuid, '2026-12-18T11:00:00Z'),
                        ($3::uuid, '2026-12-18T12:00:00Z')) as v (id, ts)
          where user_signals.id = v.id`,
        [a.id, b.id, c.id],
      );
      expect((await listSignals(asA, A)).map((s) => s.id)).toEqual([c.id, b.id, a.id]);
      expect((await listSignals(asA, A, { kinds: ["negative"] })).map((s) => s.id)).toEqual([c.id, a.id]);
      expect((await listSignals(asA, A, { dishId: MAPO, limit: 1 })).map((s) => s.id)).toEqual([c.id]);
    });

    it("cannot undo, list or record another user's signals", async () => {
      const bs = await recordSignal(asB, B, { kind: "negative", dishId: RAMEN, source: "card" });
      expect(await undoSignal(asA, B, bs.id)).toBeNull();
      expect(await undoSignal(asA, A, bs.id)).toBeNull();
      expect(await listSignals(asA, B)).toEqual([]);
      await expect(recordSignal(asA, B, { kind: "positive", dishId: RAMEN, source: "card" })).rejects.toThrow();
      const { rows } = await db.query("select undone_at from public.user_signals where id = $1", [bs.id]);
      expect(rows).toEqual([{ undone_at: null }]);
    });

    it("the app can only undo a signal, not rewrite it", async () => {
      const s = await recordSignal(asA, A, { kind: "negative", dishId: RAMEN, source: "card" });
      const res = await asA.from("user_signals").update({ kind: "positive" }).eq("id", s.id);
      expect(res.error?.code).toBe("42501"); // permission denied: only undone_at may be updated
      const [still] = await listSignals(asA, A);
      expect(still.kind).toBe("negative");
    });
  });
});
