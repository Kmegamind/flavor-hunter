/**
 * Issue #95 (AC-11-34): annotation mode on the local Supabase stack. `study_annotation_dishes`
 * (supabase/migrations/20261219213000_study_annotation_dishes.sql) is server-only like every `fh:study` table
 * (rls-coverage.test.ts checks the rules); the annotation store saves one dish's values and its per-dish answers,
 * replaces them when the dish is saved again, keeps their shape, and everything goes with the participant on withdraw.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { supabaseStudyAnnotationStore } from "../../src/server/study/annotation-store";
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

    it("saves a dish's values and its answers, and saving it again replaces them", async () => {
      const id = await newRater();
      const store = supabaseStudyAnnotationStore(admin());
      expect(await store.listDishes(id)).toEqual([]);

      await store.saveDish(id, { dishId: "A", eaten: true, sure: 2, note: "First go." }, [
        { dimension: "sweet", value: 7 },
        { dimension: "bitter", value: 0 },
        { dimension: "serving_temperature", value: 4 },
      ], V);
      await store.saveDish(id, { dishId: "B", eaten: false, sure: null, note: null }, [], V);

      expect(await store.listDishes(id)).toEqual(
        expect.arrayContaining([
          { dishId: "A", eaten: true, sure: 2, note: "First go." },
          { dishId: "B", eaten: false, sure: null, note: null },
        ]),
      );
      expect(await values(id)).toEqual([
        { dish_id: "A", dimension: "bitter", value: 0, sure: null, note: null },
        { dish_id: "A", dimension: "serving_temperature", value: 4, sure: null, note: null },
        { dish_id: "A", dimension: "sweet", value: 7, sure: null, note: null },
      ]);

      await store.saveDish(id, { dishId: "A", eaten: true, sure: 3, note: null }, [{ dimension: "sweet", value: 5 }], V);
      expect(await values(id)).toEqual([{ dish_id: "A", dimension: "sweet", value: 5, sure: null, note: null }]);
      const row = await db.query(
        "select sure, note, rubric_version from public.study_annotation_dishes where study_id = $1 and dish_id = 'A'",
        [id],
      );
      expect(row.rows).toEqual([{ sure: 3, note: null, rubric_version: V }]);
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
      const store = supabaseStudyAnnotationStore(admin());
      for (const sid of [id, other]) {
        await store.saveDish(sid, { dishId: "A", eaten: true, sure: 1, note: null }, [{ dimension: "umami", value: 3 }], V);
      }

      await withdrawFromStudy(supabaseStudyStore(admin()), id);

      expect(await store.listDishes(id)).toEqual([]);
      expect(await values(id)).toEqual([]);
      expect(await store.listDishes(other)).toEqual([{ dishId: "A", eaten: true, sure: 1, note: null }]);
    });
  });
});
