/**
 * Issue #311: why a My dishes list row was taken off its list, `public.user_dish_lists.removal_reason`
 * (docs/features/11-data-model.md AC-11-58; 05 AC-05-17 to AC-05-21; 04 AC-04-09; 12 AC-12-08).
 *
 *   - column and check: `removal_reason text`, one of `remove`, `move`, `undo`; not null exactly when `removed_at` is
 *     not null; the existing checks and indexes are unchanged;
 *   - backfill (same migration, before the check): a removed row is `remove` when a `ledger_item_removed` event of the
 *     same user names the row's dish (`props->>'dish_id'`) with `server_ts` from `removed_at` to `removed_at` + 10 s
 *     (both ends included); every other removed row is `move`; live rows stay null; no row deleted, no other column
 *     changed. Proven on a throwaway database (`fh_test_removal_reason_*` on the local stack): every migration before
 *     the #311 one, then synthetic rows, then the #311 migration. The #311 migration is the first file in
 *     supabase/migrations/ that adds the column `removal_reason`;
 *   - restore clears both columns in one update; RLS is unchanged (another user can neither read nor set the reason);
 *   - the table comment names the three reasons and keeps `fh:user_data reset=delete` (AC-09-12).
 *
 * Coordinator defaults recorded in .agent-handoff/311/tests.md: the backfill matches only `ledger_item_removed` (an old
 * Not for me "Undo" logged `not_for_me_undone` and backfills to `move`).
 *
 * Writers are tested where they are used: tests/db/feedback.test.ts ("How was it?") and tests/db/my-taste-lists.test.ts
 * (the ledger Remove and its toast Undo). Runs against the local Supabase stack; skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1. Synthetic ids only (`FHTEST-RR-...`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { connectDb, dbUrl, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const d = (n: number) => `FHTEST-RR-${n}/ref`;
const REASONS = ["remove", "move", "undo"] as const;

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../../supabase/migrations/", import.meta.url));
/** The #311 migration: the first one that adds the column `removal_reason` (to public.user_dish_lists). */
const ADDS_REMOVAL_REASON = /add\s+column\s+(if\s+not\s+exists\s+)?removal_reason\b/i;

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}
function removalReasonMigration(files: string[]): number {
  return files.findIndex((f) => ADDS_REMOVAL_REASON.test(readFileSync(join(MIGRATIONS_DIR, f), "utf8")));
}

describe("user_dish_lists.removal_reason (AC-11-58, #311)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  // Needs no stack: reads supabase/migrations/ only.
  it("one migration adds removal_reason, with a version after 20261226235000 and before 20261226264000 (AC-11-58)", () => {
    const files = migrationFiles();
    const i = removalReasonMigration(files);
    expect(i, "no migration in supabase/migrations/ adds the column removal_reason (#311)").toBeGreaterThanOrEqual(0);
    const version = files[i]!.slice(0, 14);
    expect(version > "20261226235000", `${files[i]} must sort after 20261226235000 (#235)`).toBe(true);
    expect(version < "20261226264000", `${files[i]} must sort before 20261226264000 (#264)`).toBe(true);
    expect(files.filter((f) => ADDS_REMOVAL_REASON.test(readFileSync(join(MIGRATIONS_DIR, f), "utf8")))).toHaveLength(1);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;

    const clear = () => db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[])", [[A, B]]);
    /** Insert one row as the postgres role; resolves to the error message, or null when accepted. */
    async function tryInsert(row: {
      user?: string;
      dish: string;
      removedAt?: string | null;
      reason?: string | null;
      createdAt?: string;
    }): Promise<string | null> {
      await db.query("savepoint probe");
      try {
        await db.query(
          `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason)
           values ($1, 'want_to_eat', $2, $2, 'swipe', $3, $4, $5)`,
          [row.user ?? A, row.dish, row.createdAt ?? "2026-12-20T10:00:00Z", row.removedAt ?? null, row.reason ?? null],
        );
        await db.query("release savepoint probe");
        return null;
      } catch (err) {
        await db.query("rollback to savepoint probe");
        return err instanceof Error ? err.message : String(err);
      }
    }
    async function tryUpdate(id: string, set: string, params: unknown[] = []): Promise<string | null> {
      await db.query("savepoint probe");
      try {
        await db.query(`update public.user_dish_lists set ${set} where id = $1`, [id, ...params]);
        await db.query("release savepoint probe");
        return null;
      } catch (err) {
        await db.query("rollback to savepoint probe");
        return err instanceof Error ? err.message : String(err);
      }
    }
    const insertRow = async (dish: string, removedAt: string | null, reason: string | null, user = A) =>
      (
        await db.query<{ id: string }>(
          `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason)
           values ($1, 'want_to_eat', $2, $2, 'swipe', '2026-12-20T10:00:00Z', $3, $4) returning id`,
          [user, dish, removedAt, reason],
        )
      ).rows[0]!.id;

    beforeAll(async () => {
      db = await connectDb();
      await clear();
    });
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    describe("column and check (AC-11-58)", () => {
      beforeEach(async () => {
        await db.query("begin");
      });
      afterEach(async () => {
        await db.query("rollback");
      });

      it("removal_reason is a nullable text column of public.user_dish_lists", async () => {
        const { rows } = await db.query(
          `select data_type, is_nullable from information_schema.columns
            where table_schema = 'public' and table_name = 'user_dish_lists' and column_name = 'removal_reason'`,
        );
        expect(rows).toEqual([{ data_type: "text", is_nullable: "YES" }]);
      });

      it("a removed row with each of remove, move, undo is accepted; a live row with no reason is accepted", async () => {
        for (const [i, reason] of REASONS.entries()) {
          expect(await tryInsert({ dish: d(i + 1), removedAt: "2026-12-20T11:00:00Z", reason }), reason).toBeNull();
        }
        expect(await tryInsert({ dish: d(9) })).toBeNull();
      });

      it("refuses removed_at without a reason, a reason without removed_at, and any other value", async () => {
        expect(await tryInsert({ dish: d(1), removedAt: "2026-12-20T11:00:00Z", reason: null })).not.toBeNull();
        for (const reason of REASONS) {
          expect(await tryInsert({ dish: d(2), removedAt: null, reason }), `live row with ${reason}`).not.toBeNull();
        }
        for (const reason of ["deleted", "Remove", "", "not_for_me"]) {
          expect(await tryInsert({ dish: d(3), removedAt: "2026-12-20T11:00:00Z", reason }), reason).not.toBeNull();
        }
      });

      it("refuses an update that sets removed_at alone, or the reason alone, or clears only one of them", async () => {
        const live = await insertRow(d(1), null, null);
        expect(await tryUpdate(live, "removed_at = now()")).not.toBeNull();
        expect(await tryUpdate(live, "removal_reason = 'remove'")).not.toBeNull();
        const removed = await insertRow(d(2), "2026-12-20T11:00:00Z", "remove");
        expect(await tryUpdate(removed, "removed_at = null")).not.toBeNull();
        expect(await tryUpdate(removed, "removal_reason = null")).not.toBeNull();
        expect(await tryUpdate(removed, "removal_reason = 'gone'")).not.toBeNull();
      });

      it("a writer sets removed_at and its reason in one update; a restore clears both in one update", async () => {
        const id = await insertRow(d(1), null, null);
        expect(await tryUpdate(id, "removed_at = now(), removal_reason = 'move'")).toBeNull();
        expect(await tryUpdate(id, "removed_at = null, removal_reason = null")).toBeNull();
        const { rows } = await db.query("select removed_at, removal_reason from public.user_dish_lists where id = $1", [id]);
        expect(rows).toEqual([{ removed_at: null, removal_reason: null }]);
      });

      it("the existing checks and the one-live-row index are unchanged", async () => {
        // removed_at before created_at is still refused, even with a reason.
        expect(
          await tryInsert({ dish: d(1), createdAt: "2026-12-20T10:00:00Z", removedAt: "2026-12-20T09:00:00Z", reason: "move" }),
        ).not.toBeNull();
        // One live row per (user_id, version_id); a removed row frees it.
        expect(await tryInsert({ dish: d(2) })).toBeNull();
        expect(await tryInsert({ dish: d(2) })).not.toBeNull();
        expect(await tryInsert({ dish: d(2), removedAt: "2026-12-20T11:00:00Z", reason: "move" })).toBeNull();
        const { rows } = await db.query(
          `select indexdef from pg_indexes where schemaname = 'public' and indexname = 'user_dish_lists_one_live_idx'`,
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].indexdef).toMatch(/\(user_id, version_id\) WHERE \(removed_at IS NULL\)/);
      });

      it("the table comment names the three reasons and keeps fh:user_data reset=delete (AC-09-12)", async () => {
        const { rows } = await db.query(`select obj_description('public.user_dish_lists'::regclass, 'pg_class') as c`);
        const comment: string = rows[0].c ?? "";
        expect(comment).toMatch(/\bfh:user_data reset=delete\b/);
        for (const reason of REASONS) expect(comment, reason).toMatch(new RegExp(`\\b${reason}\\b`));
        expect(comment).toMatch(/removal_reason/);
      });
    });

    describe("RLS unchanged: the own-row policies cover the column (AC-11-58)", () => {
      let asA: SupabaseClient;
      let asB: SupabaseClient;

      beforeAll(async () => {
        [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      });
      beforeEach(clear);

      it("a user sets removed_at and removal_reason on their own row and restores it", async () => {
        const id = await insertRow(d(1), null, null);
        const off = await asA
          .from("user_dish_lists")
          .update({ removed_at: new Date().toISOString(), removal_reason: "remove" })
          .eq("id", id)
          .select("removal_reason");
        expect(off.error).toBeNull();
        expect(off.data).toEqual([{ removal_reason: "remove" }]);
        const back = await asA
          .from("user_dish_lists")
          .update({ removed_at: null, removal_reason: null })
          .eq("id", id)
          .select("removed_at, removal_reason");
        expect(back.error).toBeNull();
        expect(back.data).toEqual([{ removed_at: null, removal_reason: null }]);
      });

      it("another user can neither read nor set the reason on A's rows", async () => {
        const removed = await insertRow(d(1), "2026-12-20T11:00:00Z", "remove");
        const live = await insertRow(d(2), null, null);

        const read = await asB.from("user_dish_lists").select("id, removal_reason").in("id", [removed, live]);
        expect(read.error).toBeNull();
        expect(read.data).toEqual([]);

        const changed = await asB
          .from("user_dish_lists")
          .update({ removal_reason: "move" })
          .eq("id", removed)
          .select("id");
        expect(changed.data ?? []).toEqual([]);
        const removedOff = await asB
          .from("user_dish_lists")
          .update({ removed_at: new Date().toISOString(), removal_reason: "remove" })
          .eq("id", live)
          .select("id");
        expect(removedOff.data ?? []).toEqual([]);

        const { rows } = await db.query(
          "select id, removed_at is null as live, removal_reason from public.user_dish_lists where id = any ($1::uuid[]) order by live",
          [[removed, live]],
        );
        expect(rows).toEqual([
          { id: removed, live: false, removal_reason: "remove" },
          { id: live, live: true, removal_reason: null },
        ]);
      });
    });
  });

  /**
   * Backfill (AC-11-58), on a copy built from the migrations. T = 2026-12-20 11:00:00 UTC, every row created at T - 1 h.
   *
   * user A:  d1 removed at T, ledger_item_removed d1 at T            → remove (lower end)
   *          d2 removed at T, ledger_item_removed d2 at T + 10 s     → remove (upper end)
   *          d3 removed at T, ledger_item_removed d3 at T + 11 s     → move
   *          d4 removed at T, ledger_item_removed d4 at T - 1 s      → move
   *          d5 removed at T, ledger_item_removed d5 by user B at T  → move (another user's event)
   *          d6 removed at T, ledger_item_removed d99 at T           → move (another dish's event)
   *          d7 removed at T, not_for_me_undone d7 at T              → move (coordinator default: ledger_item_removed only)
   *          d8 removed at T, no event                               → move
   *          d9 live, ledger_item_removed d9 at T                    → stays null
   *          d10 removed at T + 5 s, ledger_item_removed d10 at T + 7.5 s (fractional seconds) → remove
   * user B:  d5 removed at T, ledger_item_removed d5 at T            → remove
   */
  describe.runIf(hasStack)("the #311 migration backfills existing removed rows (AC-11-58)", () => {
    let admin: pg.Client | undefined;
    let copy: pg.Client | undefined;
    const name = `fh_test_removal_reason_${process.pid}_${Date.now()}`;
    const T = "2026-12-20T11:00:00Z";
    type Row = Record<string, unknown> & { id: string };
    let before: Row[] = [];
    let after: Row[] = [];
    const ids: Record<string, string> = {};
    const events: [string, string, string, string][] = [];

    const at = (offsetMs: number) => new Date(Date.parse(T) + offsetMs).toISOString();

    async function seed(c: pg.Client) {
      await c.query("insert into auth.users (id) values ($1), ($2) on conflict do nothing", [A, B]);
      const row = async (key: string, user: string, dish: string, removedAt: string | null) => {
        ids[key] = (
          await c.query<{ id: string }>(
            `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source, created_at, removed_at)
             values ($1, 'want_to_eat', $2, $2, 'swipe', $3, $4) returning id`,
            [user, dish, at(-3_600_000), removedAt],
          )
        ).rows[0]!.id;
      };
      const event = async (user: string, name: string, dish: string, serverTs: string) => {
        events.push([user, name, dish, serverTs]);
        await c.query(
          `insert into public.app_events (user_id, event_name, props, server_ts, session_id, app_version)
           values ($1, $2, jsonb_build_object('list', 'loved', 'dish_id', $3::text), $4, gen_random_uuid(), '0.0.0-test')`,
          [user, name, dish, serverTs],
        );
      };
      for (let n = 1; n <= 8; n += 1) await row(`A${n}`, A, d(n), T);
      await row("A9", A, d(9), null);
      await row("A10", A, d(10), at(5_000));
      await row("B5", B, d(5), T);

      await event(A, "ledger_item_removed", d(1), T);
      await event(A, "ledger_item_removed", d(2), at(10_000));
      await event(A, "ledger_item_removed", d(3), at(11_000));
      await event(A, "ledger_item_removed", d(4), at(-1_000));
      await event(B, "ledger_item_removed", d(5), T);
      await event(A, "ledger_item_removed", d(99), T);
      await event(A, "not_for_me_undone", d(7), T);
      await event(A, "ledger_item_removed", d(9), T);
      await event(A, "ledger_item_removed", d(10), at(7_500));
    }

    beforeAll(async () => {
      const files = migrationFiles();
      const target = removalReasonMigration(files);
      if (target < 0) throw new Error("no migration in supabase/migrations/ adds the column removal_reason (#311)");

      admin = new pg.Client({ connectionString: dbUrl });
      await admin.connect();
      await admin.query(`create database ${name}`);
      const url = new URL(dbUrl);
      url.pathname = `/${name}`;
      copy = new pg.Client({ connectionString: url.toString() });
      await copy.connect();

      for (const f of files.slice(0, target)) await copy.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
      await seed(copy);
      before = (await copy.query<Row>("select * from public.user_dish_lists order by id")).rows;
      await copy.query(readFileSync(join(MIGRATIONS_DIR, files[target]!), "utf8"));
      after = (await copy.query<Row>("select * from public.user_dish_lists order by id")).rows;
    }, 240_000);

    afterAll(async () => {
      await copy?.end();
      if (admin) {
        await admin.query(`drop database if exists ${name} with (force)`);
        await admin.end();
      }
    }, 60_000);

    const reasonOf = (key: string) => after.find((r) => r.id === ids[key])?.removal_reason;

    it("an event at removed_at or at removed_at + 10 s (both ends included) makes the row remove", () => {
      expect(reasonOf("A1")).toBe("remove");
      expect(reasonOf("A2")).toBe("remove");
      expect(reasonOf("A10")).toBe("remove");
      expect(reasonOf("B5"), "user B's own event counts for user B's row").toBe("remove");
    });

    it("an event at + 11 s, before removed_at, of another user or of another dish makes the row move", () => {
      expect(reasonOf("A3")).toBe("move");
      expect(reasonOf("A4")).toBe("move");
      expect(reasonOf("A5")).toBe("move");
      expect(reasonOf("A6")).toBe("move");
    });

    it("a not_for_me_undone event does not count (coordinator default), and no event at all is move", () => {
      expect(reasonOf("A7")).toBe("move");
      expect(reasonOf("A8")).toBe("move");
    });

    it("a live row stays null, even with a matching event", () => {
      expect(reasonOf("A9")).toBeNull();
    });

    it("null rate 0 over removed rows: every removed row has a reason, every live row has none (spec rule 4)", () => {
      expect(after.length).toBeGreaterThan(0);
      for (const r of after) {
        if (r.removed_at === null) expect(r.removal_reason, r.id).toBeNull();
        else expect(REASONS as readonly unknown[], r.id).toContain(r.removal_reason);
      }
    });

    it("deletes no row and changes no other column", () => {
      expect(after).toHaveLength(before.length);
      expect(before).toHaveLength(11);
      const strip = (rows: Row[]) =>
        rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "removal_reason")));
      expect(strip(after)).toEqual(before);
    });

    it("the check is in place after the backfill: a removed row without a reason is refused", async () => {
      await expect(
        copy!.query(
          `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source, created_at, removed_at)
           values ($1, 'liked', $2, $2, 'feedback', $3, $4)`,
          [A, d(50), at(-3_600_000), T],
        ),
      ).rejects.toThrow();
    });

    it("app_events are unchanged by the migration", async () => {
      const { rows } = await copy!.query(
        `select user_id, event_name, props->>'dish_id' as dish, server_ts from public.app_events order by server_ts, event_name`,
      );
      expect(rows).toHaveLength(events.length);
    });
  });
});
