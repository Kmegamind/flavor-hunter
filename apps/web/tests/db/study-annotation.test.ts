/**
 * Issue #95 (AC-11-34): the first annotation method's tables on the local Supabase stack. The 0-10 flow was replaced
 * by band-and-rank (owner decision 2026-12-20, tests/db/study-band-rank.test.ts), but the owner's rows in
 * `study_annotation_dishes` (supabase/migrations/20261219225000_study_annotation_dishes.sql) and `study_annotations`
 * stay: they are server-only like every `fh:study` table (rls-coverage.test.ts checks the rules), keep their shape,
 * and go with the participant on withdraw.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { consentToStudy, withdrawFromStudy } from "../../src/server/study/study";
import { supabaseStudyStore } from "../../src/server/study/supabase-store";
import { apiClient, connectDb, hasStack, required, signedInClient } from "./helpers";

const DENIED = "42501"; // insufficient_privilege
const V = "annotation-rubric-v1";

describe("study_annotation_dishes", () => {
  it.runIf(required)("the local stack and its secret key are configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack).toBe(true);
    expect(process.env.SUPABASE_SECRET_KEY, "SUPABASE_SECRET_KEY unset").toBeTruthy();
  });

  describe.runIf(hasStack && !!process.env.SUPABASE_SECRET_KEY)("on the local stack", () => {
    let db: pg.Client;
    const created: string[] = [];
    const admin = () =>
      createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    const newRater = async () => {
      const id = await consentToStudy(supabaseStudyStore(admin()), null);
      created.push(id);
      return id;
    };
    const values = async (id: string) =>
      (
        await db.query(
          "select dish_id, dimension, value, sure, note from public.study_annotations where study_id = $1 order by dish_id, dimension",
          [id],
        )
      ).rows;
    const dishes = async (id: string) =>
      (await db.query("select dish_id, eaten, sure from public.study_annotation_dishes where study_id = $1", [id])).rows;

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      if (created.length) {
        await db.query("delete from public.study_participants where study_id = any ($1::uuid[])", [created]);
      }
      await db?.end();
    });

    it("is closed to signed-out and signed-in Data API clients", async () => {
      for (const client of [apiClient(), await signedInClient("A")]) {
        expect((await client.from("study_annotation_dishes").select("*").limit(1)).error?.code).toBe(DENIED);
        expect((await client.from("study_annotation_dishes").insert({})).error?.code).toBe(DENIED);
      }
    });

    it("refuses an eaten dish without how sure, a dish not eaten with answers, and an unknown rubric version", async () => {
      const id = await newRater();
      for (const sql of [
        "insert into public.study_annotation_dishes (study_id, dish_id, eaten, rubric_version) values ($1, 'X', true, 'annotation-rubric-v1')",
        "insert into public.study_annotation_dishes (study_id, dish_id, eaten, sure, rubric_version) values ($1, 'X', false, 2, 'annotation-rubric-v1')",
        "insert into public.study_annotation_dishes (study_id, dish_id, eaten, note, rubric_version) values ($1, 'X', false, 'n', 'annotation-rubric-v1')",
        "insert into public.study_annotation_dishes (study_id, dish_id, eaten, sure, rubric_version) values ($1, 'X', true, 4, 'annotation-rubric-v1')",
        "insert into public.study_annotation_dishes (study_id, dish_id, eaten, sure, rubric_version) values ($1, 'X', true, 2, 'v1')",
      ]) {
        await expect(db.query(sql, [id])).rejects.toThrow(/check constraint/);
      }
    });

    it("withdraw deletes the rater's annotations, and nothing of another rater", async () => {
      const id = await newRater();
      const other = await newRater();
      for (const sid of [id, other]) {
        await db.query(
          "insert into public.study_annotation_dishes (study_id, dish_id, eaten, sure, rubric_version) values ($1, 'A', true, 1, $2)",
          [sid, V],
        );
        await db.query(
          "insert into public.study_annotations (study_id, dish_id, dimension, value) values ($1, 'A', 'umami', 3)",
          [sid],
        );
      }

      await withdrawFromStudy(supabaseStudyStore(admin()), id);

      expect(await dishes(id)).toEqual([]);
      expect(await values(id)).toEqual([]);
      expect(await dishes(other)).toEqual([{ dish_id: "A", eaten: true, sure: 1 }]);
      expect(await values(other)).toEqual([{ dish_id: "A", dimension: "umami", value: 3, sure: null, note: null }]);
    });
  });
});
