/**
 * Issue #340 (data loss; PRD rule 4, AC-11-58, AC-02-27): the Undo of a Today card's Not for me restores exactly the
 * Liked / Want to eat row that Not for me moved off, by id, with no time window.
 *
 * Migration `20261227420000_list_moved_from.sql` adds `public.user_dish_lists.moved_from uuid null references
 * public.user_dish_lists (id)`. `supabaseCardListStore(client)`:
 *   - `add(userId, { list: "not_for_me", ..., movedFrom })` writes `moved_from`;
 *   - `end(userId, notForMeId, "undo")` restores the row named by `moved_from` (only if it was ended as `move`, and only
 *     when no other row of the version is live); `moved_from` null restores nothing; no `removed_at` window.
 *   - RLS: another user's row can never be revived through `moved_from`.
 *
 * Allowed null rate of `moved_from` (CLAUDE.md spec rule 4): null on every row except a Not for me row that ended a
 * Liked / Want to eat row; this file checks it is set on that row.
 *
 * Runs against the local Supabase stack as the signed-in user; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 * Synthetic ids only (`FHTEST-CMF-...`).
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
const d = (n: number) => `FHTEST-CMF-${n}/ref`;

/** The Not for me row's created_at in every case below. */
const NFM_AT = "2026-12-20T10:00:00Z";

type Row = { id: string; user_id: string; list: string; removed_at: Date | null; removal_reason: string | null; moved_from: string | null };

describe("user_dish_lists.moved_from: Undo of Not for me restores the moved-off row by id (#340, AC-11-58)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    // Not for me rows (which point at the others) first, so the foreign key never blocks the clean-up.
    const clear = async () => {
      await db.query(
        "update public.user_dish_lists set moved_from = null where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-CMF-%'",
        [[A, B]],
      );
      await db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-CMF-%'", [
        [A, B],
      ]);
    };
    const insertRow = async (row: {
      dish: string;
      list: "liked" | "want_to_eat" | "not_for_me";
      createdAt: string;
      removedAt?: string | null;
      reason?: string | null;
      movedFrom?: string | null;
      user?: string;
    }) =>
      (
        await db.query<{ id: string }>(
          `insert into public.user_dish_lists
             (user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason, moved_from)
           values ($1, $2, $3, $3, 'card', $4, $5, $6, $7) returning id`,
          [row.user ?? A, row.list, row.dish, row.createdAt, row.removedAt ?? null, row.reason ?? null, row.movedFrom ?? null],
        )
      ).rows[0]!.id;
    const rowOf = async (id: string) =>
      (
        await db.query<Row>(
          "select id, user_id, list, removed_at, removal_reason, moved_from from public.user_dish_lists where id = $1",
          [id],
        )
      ).rows[0];
    const liveIds = async (dish: string, user: string = A) =>
      (
        await db.query<{ id: string }>(
          "select id from public.user_dish_lists where user_id = $1 and version_id = $2 and removed_at is null",
          [user, dish],
        )
      ).rows.map((r) => r.id);

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
      asB = await signedInClient("B");
      await clear();
    });
    beforeEach(async () => {
      await clear();
    });
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("the column exists: uuid, nullable, a foreign key to user_dish_lists (id)", async () => {
      const col = await db.query<{ data_type: string; is_nullable: string }>(
        `select data_type, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'user_dish_lists' and column_name = 'moved_from'`,
      );
      expect(col.rows, "public.user_dish_lists.moved_from").toEqual([{ data_type: "uuid", is_nullable: "YES" }]);
      const fk = await db.query<{ ref: string }>(
        `select confrelid::regclass::text as ref from pg_constraint c
          where c.conrelid = 'public.user_dish_lists'::regclass and c.contype = 'f'
            and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any (c.conkey)
                         and a.attname = 'moved_from')`,
      );
      expect(fk.rows.map((r) => r.ref)).toEqual(["user_dish_lists"]);
    });

    it("add() of a Not for me row writes moved_from = the row it moved off (non-null after the write)", async () => {
      const liked = await insertRow({ dish: d(1), list: "liked", createdAt: "2026-12-20T08:00:00Z", removedAt: "2026-12-20T09:00:00Z", reason: "move" });
      const { id } = await supabaseCardListStore(asA).add(A, {
        list: "not_for_me",
        dishId: d(1),
        versionId: d(1),
        source: "card",
        movedFrom: liked,
      } as Parameters<ReturnType<typeof supabaseCardListStore>["add"]>[1]);
      expect((await rowOf(id))!.moved_from).toBe(liked);
    });

    it.each([
      ["1 hour before", "2026-12-20T08:00:00Z", "2026-12-20T09:00:00Z"],
      ["1 hour after (clock skew)", "2026-12-20T08:00:00Z", "2026-12-20T11:00:00Z"],
    ])(
      "Undo restores the row named by moved_from even when its removed_at is %s the Not for me row's created_at",
      async (_label, createdAt, removedAt) => {
        const liked = await insertRow({ dish: d(2), list: "liked", createdAt, removedAt, reason: "move" });
        const nfm = await insertRow({ dish: d(2), list: "not_for_me", createdAt: NFM_AT, movedFrom: liked });
        expect(await supabaseCardListStore(asA).end(A, nfm, "undo")).toBe(true);
        const nfmRow = await rowOf(nfm);
        expect(nfmRow!.removal_reason).toBe("undo");
        const likedRow = await rowOf(liked);
        expect(likedRow!.removed_at, "the moved-off row is live again").toBeNull();
        expect(likedRow!.removal_reason).toBeNull();
        expect(await liveIds(d(2))).toEqual([liked]);
      },
    );

    it.each(["liked", "want_to_eat"] as const)(
      "Undo does not restore a %s row of the same version ended as move that is not the moved_from row (e.g. by Eat this)",
      async (list) => {
        // The moved_from row, ended long ago; another row of the version ended as move right next to the Not for me row.
        const named = await insertRow({ dish: d(3), list: "liked", createdAt: "2026-12-19T08:00:00Z", removedAt: "2026-12-19T09:00:00Z", reason: "move" });
        const other = await insertRow({ dish: d(3), list, createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
        const nfm = await insertRow({ dish: d(3), list: "not_for_me", createdAt: NFM_AT, movedFrom: named });
        expect(await supabaseCardListStore(asA).end(A, nfm, "undo")).toBe(true);
        const otherRow = await rowOf(other);
        expect(otherRow!.removed_at, "the row not named by moved_from stays ended").not.toBeNull();
        expect(otherRow!.removal_reason).toBe("move");
        expect(await liveIds(d(3))).toEqual([named]);
      },
    );

    it("Undo of a Not for me row with moved_from null restores nothing, even a row ended as move at the same moment", async () => {
      const liked = await insertRow({ dish: d(4), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      const nfm = await insertRow({ dish: d(4), list: "not_for_me", createdAt: NFM_AT, movedFrom: null });
      expect(await supabaseCardListStore(asA).end(A, nfm, "undo")).toBe(true);
      expect((await rowOf(nfm))!.removal_reason).toBe("undo");
      const likedRow = await rowOf(liked);
      expect(likedRow!.removed_at).not.toBeNull();
      expect(likedRow!.removal_reason).toBe("move");
      expect(await liveIds(d(4))).toEqual([]);
    });

    it.each(["remove", "undo"] as const)(
      "Undo does not revive the moved_from row when it was ended as %s (not move)",
      async (reason) => {
        const liked = await insertRow({ dish: d(5), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason });
        const nfm = await insertRow({ dish: d(5), list: "not_for_me", createdAt: NFM_AT, movedFrom: liked });
        expect(await supabaseCardListStore(asA).end(A, nfm, "undo")).toBe(true);
        const likedRow = await rowOf(liked);
        expect(likedRow!.removed_at).not.toBeNull();
        expect(likedRow!.removal_reason).toBe(reason);
        expect(await liveIds(d(5))).toEqual([]);
      },
    );

    it("[RLS] user B cannot revive user A's row through moved_from (insert refused, or B's Undo leaves A's row ended)", async () => {
      const aRow = await insertRow({ dish: d(6), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      // B writes a Not for me row naming A's row, through the API as B.
      const { data, error } = await asB
        .from("user_dish_lists")
        .insert({ user_id: B, list: "not_for_me", dish_id: d(6), version_id: d(6), source: "card", moved_from: aRow })
        .select("id")
        .maybeSingle();
      if (!error && data) {
        const bNfm = (data as { id: string }).id;
        // Whether or not the insert is refused, B's Undo through the store must never touch A's row.
        await supabaseCardListStore(asB)
          .end(B, bNfm, "undo")
          .catch(() => false);
      } else {
        // Refused: the reason is about moved_from / the reference, not a missing column.
        expect(error?.message ?? "", "refused for the reference, not because the column is missing").not.toMatch(
          /column .*moved_from.* does not exist|Could not find the 'moved_from' column/i,
        );
      }
      const aRowAfter = await rowOf(aRow);
      expect(aRowAfter!.user_id).toBe(A);
      expect(aRowAfter!.removed_at, "A's row stays ended").not.toBeNull();
      expect(aRowAfter!.removal_reason).toBe("move");
      expect(await liveIds(d(6), A)).toEqual([]);
    });

    it("[RLS] user B cannot point an own row's moved_from at user A's row and then revive it by update", async () => {
      const aRow = await insertRow({ dish: d(7), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      const bNfm = await insertRow({ dish: d(7), list: "not_for_me", createdAt: NFM_AT, user: B });
      const { error } = await asB.from("user_dish_lists").update({ moved_from: aRow }).eq("id", bNfm);
      expect(error?.message ?? "").not.toMatch(/column .*moved_from.* does not exist|Could not find the 'moved_from' column/i);
      await supabaseCardListStore(asB)
        .end(B, bNfm, "undo")
        .catch(() => false);
      const aRowAfter = await rowOf(aRow);
      expect(aRowAfter!.removed_at, "A's row stays ended").not.toBeNull();
      expect(aRowAfter!.removal_reason).toBe("move");
    });

    /**
     * #346 round 2: the rollback of a Not for me whose add committed but lost its reply ends the row that add wrote:
     * `endWrittenFor(userId, versionId, movedFrom)` (name proposed by the coordinator; a rename goes through a test change
     * request) ends as `undo` only the user's live card-sourced not_for_me row of that version with that moved_from.
     */
    const endWrittenFor = (client: SupabaseClient, user: string, version: string, movedFrom: string) =>
      (
        supabaseCardListStore(client) as unknown as {
          endWrittenFor(u: string, v: string, m: string): Promise<unknown>;
        }
      ).endWrittenFor(user, version, movedFrom);

    it("endWrittenFor ends the live card Not for me row of the version with that moved_from, as undo", async () => {
      const liked = await insertRow({ dish: d(8), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      const nfm = await insertRow({ dish: d(8), list: "not_for_me", createdAt: NFM_AT, movedFrom: liked });
      await endWrittenFor(asA, A, d(8), liked);
      const row = await rowOf(nfm);
      expect(row!.removed_at, "the written Not for me row is ended").not.toBeNull();
      expect(row!.removal_reason).toBe("undo");
    });

    it("endWrittenFor ends nothing when no row matches: another moved_from, moved_from null, another version", async () => {
      const liked = await insertRow({ dish: d(9), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      const other = await insertRow({ dish: d(9), list: "liked", createdAt: "2026-12-19T09:00:00Z", removedAt: "2026-12-19T10:00:00Z", reason: "move" });
      const nfm = await insertRow({ dish: d(9), list: "not_for_me", createdAt: NFM_AT, movedFrom: other });
      const nullNfm = await insertRow({ dish: d(10), list: "not_for_me", createdAt: NFM_AT, movedFrom: null });
      await endWrittenFor(asA, A, d(9), liked);
      await endWrittenFor(asA, A, d(10), liked);
      await endWrittenFor(asA, A, d(11), other);
      expect((await rowOf(nfm))!.removed_at, "moved_from names another row").toBeNull();
      expect((await rowOf(nullNfm))!.removed_at, "moved_from null").toBeNull();
    });

    it("endWrittenFor does not end a Not for me row of another source", async () => {
      const liked = await insertRow({ dish: d(12), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      const nfm = await insertRow({ dish: d(12), list: "not_for_me", createdAt: NFM_AT, movedFrom: liked });
      await db.query("update public.user_dish_lists set source = 'swipe' where id = $1", [nfm]);
      await endWrittenFor(asA, A, d(12), liked);
      expect((await rowOf(nfm))!.removed_at).toBeNull();
    });

    it("[RLS] endWrittenFor never ends another user's row, whichever user id is passed", async () => {
      const bLiked = await insertRow({ dish: d(13), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move", user: B });
      const bNfm = await insertRow({ dish: d(13), list: "not_for_me", createdAt: NFM_AT, movedFrom: bLiked, user: B });
      await endWrittenFor(asA, A, d(13), bLiked);
      await endWrittenFor(asA, B, d(13), bLiked).catch(() => undefined);
      const row = await rowOf(bNfm);
      expect(row!.user_id).toBe(B);
      expect(row!.removed_at, "B's Not for me row stays live").toBeNull();
    });

    /**
     * #346 round 2, item 2 (card-signals-deps.ts restoreMoved): another row of the version can only become live between
     * the Not for me row's end and the restore (one live row per version). A second session holds the moved row's lock,
     * waits until the Undo's restore is blocked on it, then writes a live row of the version and commits. The Undo must
     * still succeed (no throw, true), the Not for me row is ended as undo, and the moved_from row stays ended.
     */
    it("Undo does not revive the moved_from row while another row of the version is live, and still succeeds", async () => {
      const liked = await insertRow({ dish: d(14), list: "liked", createdAt: "2026-12-20T09:00:00Z", removedAt: NFM_AT, reason: "move" });
      const nfm = await insertRow({ dish: d(14), list: "not_for_me", createdAt: NFM_AT, movedFrom: liked });
      const other = await connectDb();
      let otherLive: string | undefined;
      let undo: Promise<unknown> | undefined;
      try {
        await other.query("begin");
        await other.query("select id from public.user_dish_lists where id = $1 for update", [liked]);
        undo = supabaseCardListStore(asA)
          .end(A, nfm, "undo")
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        // Wait until the Not for me row is ended and a statement is blocked on the moved row's lock (the restore), or
        // until the Undo has already answered (a restore that never reaches the row).
        let settled = false;
        void undo.then(() => (settled = true));
        for (let i = 0; i < 100 && !settled; i++) {
          const ended = (await rowOf(nfm))!.removed_at !== null;
          const waiting = await db.query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity
              where wait_event_type = 'Lock' and query ilike '%user_dish_lists%' and pid <> pg_backend_pid()`,
          );
          if (ended && waiting.rows[0]!.n > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        otherLive = (
          await other.query<{ id: string }>(
            `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source)
             values ($1, 'want_to_eat', $2, $2, 'my_taste') returning id`,
            [A, d(14)],
          )
        ).rows[0]!.id;
        await other.query("commit");
      } catch (err) {
        await other.query("rollback").catch(() => undefined);
        throw err;
      } finally {
        await other.end();
      }
      const outcome = (await undo!) as { value?: unknown; error?: unknown };
      expect(outcome.error, `the Undo itself succeeds: ${String(outcome.error)}`).toBeUndefined();
      expect(outcome.value).toBe(true);
      const nfmRow = await rowOf(nfm);
      expect(nfmRow!.removed_at).not.toBeNull();
      expect(nfmRow!.removal_reason).toBe("undo");
      const likedRow = await rowOf(liked);
      expect(likedRow!.removed_at, "the moved_from row is not revived").not.toBeNull();
      expect(likedRow!.removal_reason).toBe("move");
      expect(await liveIds(d(14))).toEqual([otherLive]);
    });
  });
});
