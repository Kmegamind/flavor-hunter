/**
 * Issue #77 (AC-11-29, AC-11-33): the rating-study tables (supabase/migrations/20261219171000_study_tables.sql)
 * against the local Supabase stack.
 *   - Closed to the browser: signed-out and signed-in Data API clients can neither read nor write them.
 *   - The study store (src/server/study/supabase-store.ts) on the service-role client: consent creates one
 *     participant and one study_started event; withdraw deletes the participant and, through the cascade, every
 *     rating, annotation and event with its study id, and nothing of another participant.
 *   - Rating and annotation rows keep their shape (check constraints).
 * The server-only rules themselves (RLS on, no policies, no client grants) are checked in rls-coverage.test.ts.
 * Skipped without a stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { consentToStudy, withdrawFromStudy } from "../../src/server/study/study";
import { supabaseStudyStore } from "../../src/server/study/supabase-store";
import { apiClient, connectDb, hasStack, required, signedInClient } from "./helpers";

const DENIED = "42501"; // insufficient_privilege
const STUDY_TABLES = ["study_participants", "study_ratings", "study_annotations", "study_events"] as const;

describe("rating-study tables", () => {
  it.runIf(required)("the local stack and its secret key are configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack).toBe(true);
    expect(process.env.SUPABASE_SECRET_KEY, "SUPABASE_SECRET_KEY unset").toBeTruthy();
  });

  describe.runIf(hasStack && !!process.env.SUPABASE_SECRET_KEY)("on the local stack", () => {
    let db: pg.Client;
    const created: string[] = [];
    const store = () =>
      supabaseStudyStore(
        createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
          auth: { persistSession: false, autoRefreshToken: false },
        }),
      );
    const count = async (table: string, studyId: string) =>
      Number(
        (await db.query(`select count(*) as n from public.${table} where study_id = $1`, [studyId])).rows[0].n,
      );

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      if (created.length) {
        await db.query("delete from public.study_participants where study_id = any ($1::uuid[])", [created]);
      }
      await db?.end();
    });

    it.each(STUDY_TABLES)("%s is closed to signed-out and signed-in Data API clients", async (table) => {
      for (const client of [apiClient(), await signedInClient("A")]) {
        const read = await client.from(table).select("*").limit(1);
        expect(read.error?.code).toBe(DENIED);
        const write = await client.from(table).insert({});
        expect(write.error?.code).toBe(DENIED);
      }
    });

    it("consent creates one participant and one study_started event", async () => {
      const id = await consentToStudy(store(), null);
      created.push(id);
      expect(await count("study_participants", id)).toBe(1);
      const { rows } = await db.query(
        "select event_name, props from public.study_events where study_id = $1",
        [id],
      );
      expect(rows).toEqual([{ event_name: "study_started", props: { study_id: id } }]);
    });

    it("withdraw deletes every study row of that participant and nothing of another", async () => {
      const id = await consentToStudy(store(), null);
      const other = await consentToStudy(store(), null);
      created.push(id, other);
      for (const sid of [id, other]) {
        await db.query(
          "insert into public.study_ratings (study_id, dish_id, eaten, rating) values ($1, 'EA-JP-044/ref', true, 'loved')",
          [sid],
        );
        await db.query(
          "insert into public.study_annotations (study_id, dish_id, dimension, value, sure) values ($1, 'EA-JP-044/ref', 'sweet', 7, 2)",
          [sid],
        );
      }

      expect(await withdrawFromStudy(store(), id)).toBe(true);
      for (const table of STUDY_TABLES) expect(await count(table, id), table).toBe(0);
      for (const table of STUDY_TABLES) expect(await count(table, other), table).toBe(1);
    });

    it("a rating is either eaten with a rating, or not eaten with no rating", async () => {
      const id = await consentToStudy(store(), null);
      created.push(id);
      const insert = (eaten: boolean, rating: string | null, wouldTry: string | null, dish: string) =>
        db.query(
          "insert into public.study_ratings (study_id, dish_id, eaten, rating, would_try) values ($1, $2, $3, $4, $5)",
          [id, dish, eaten, rating, wouldTry],
        );
      await expect(insert(true, "fine", null, "D1")).resolves.toBeTruthy();
      await expect(insert(false, null, null, "D2")).resolves.toBeTruthy(); // "Haven't had it", before "Would you try it?"
      await expect(insert(false, null, "maybe", "D3")).resolves.toBeTruthy();
      await expect(insert(true, null, null, "D4")).rejects.toThrow(/check constraint/);
      await expect(insert(false, "loved", null, "D5")).rejects.toThrow(/check constraint/);
      await expect(insert(true, "fine", "yes", "D6")).rejects.toThrow(/check constraint/);
      await expect(insert(true, "great", null, "D7")).rejects.toThrow(/check constraint/);
    });

    it("an annotation value is 0-10 and sure is 1-3", async () => {
      const id = await consentToStudy(store(), null);
      created.push(id);
      const insert = (dimension: string, value: number, sure: number | null) =>
        db.query(
          "insert into public.study_annotations (study_id, dish_id, dimension, value, sure) values ($1, 'D1', $2, $3, $4)",
          [id, dimension, value, sure],
        );
      await expect(insert("sweet", 0, null)).resolves.toBeTruthy();
      await expect(insert("sour", 10, 3)).resolves.toBeTruthy();
      await expect(insert("salty", 11, 1)).rejects.toThrow(/check constraint/);
      await expect(insert("bitter", 5, 4)).rejects.toThrow(/check constraint/);
    });
  });
});
