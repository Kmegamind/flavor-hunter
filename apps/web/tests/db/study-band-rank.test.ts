/**
 * Band-and-rank annotation (owner decision 2026-12-20, AC-11-34) on the local Supabase stack. The three tables of
 * supabase/migrations/20261220120000_study_band_rank.sql are server-only like every `fh:study` table
 * (rls-coverage.test.ts checks the rules); the store saves the eaten answers, a dimension's raw answers with the
 * derived score, how sure and the note, replaces them when the dimension is saved again, the tables keep their shape
 * (strict order, no ties), and everything goes with the participant on withdraw.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { supabaseBandRankStore } from "../../src/server/study/band-rank-store";
import { consentToStudy, withdrawFromStudy } from "../../src/server/study/study";
import { supabaseStudyStore } from "../../src/server/study/supabase-store";
import { apiClient, connectDb, hasStack, required, signedInClient } from "./helpers";

const DENIED = "42501"; // insufficient_privilege
const M = "band-rank-v1";
const V = "annotation-rubric-v1";
const TABLES = ["study_band_rank_dishes", "study_band_rank_answers", "study_band_rank_dimensions"] as const;

describe("study_band_rank tables", () => {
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
    const answers = async (id: string) =>
      (
        await db.query(
          `select dish_id, dimension, band, position, band_size, category, score, method, rubric_version
           from public.study_band_rank_answers where study_id = $1 order by dimension, dish_id`,
          [id],
        )
      ).rows;
    const progress = async (id: string) =>
      (
        await db.query(
          "select dimension, sure, note, method, rubric_version from public.study_band_rank_dimensions where study_id = $1 order by dimension",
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
        for (const table of TABLES) {
          expect((await client.from(table).select("*").limit(1)).error?.code, table).toBe(DENIED);
          expect((await client.from(table).insert({})).error?.code, table).toBe(DENIED);
        }
      }
    });

    it("saves the eaten answers once per dish", async () => {
      const id = await newRater();
      const store = supabaseBandRankStore(admin());
      expect(await store.listDishes(id)).toEqual([]);
      await store.saveDishes(id, [
        { dishId: "A", eaten: true },
        { dishId: "B", eaten: false },
      ], M);
      expect((await store.listDishes(id)).sort((x, y) => x.dishId.localeCompare(y.dishId))).toEqual([
        { dishId: "A", eaten: true },
        { dishId: "B", eaten: false },
      ]);
    });

    it("saves a dimension's raw answers, score, how sure and note, and saving it again replaces them", async () => {
      const id = await newRater();
      const store = supabaseBandRankStore(admin());
      await store.saveDimension(id, {
        dimension: "sweet",
        answers: [
          { dishId: "A", band: "clear", position: 0, bandSize: 3, category: null, score: 6 },
          { dishId: "B", band: "clear", position: 1, bandSize: 3, category: null, score: 5 },
          { dishId: "C", band: "clear", position: 2, bandSize: 3, category: null, score: 4 },
          { dishId: "D", band: "extreme", position: null, bandSize: null, category: null, score: 10 },
        ],
        sure: 2,
        note: "Close call.",
        method: M,
        rubricVersion: V,
      });
      await store.saveDimension(id, {
        dimension: "serving_temperature",
        answers: [{ dishId: "A", band: null, position: null, bandSize: null, category: 4, score: null }],
        sure: 3,
        note: null,
        method: M,
        rubricVersion: V,
      });
      expect(await answers(id)).toEqual([
        { dish_id: "A", dimension: "serving_temperature", band: null, position: null, band_size: null, category: 4, score: null, method: M, rubric_version: V },
        { dish_id: "A", dimension: "sweet", band: "clear", position: 0, band_size: 3, category: null, score: 6, method: M, rubric_version: V },
        { dish_id: "B", dimension: "sweet", band: "clear", position: 1, band_size: 3, category: null, score: 5, method: M, rubric_version: V },
        { dish_id: "C", dimension: "sweet", band: "clear", position: 2, band_size: 3, category: null, score: 4, method: M, rubric_version: V },
        { dish_id: "D", dimension: "sweet", band: "extreme", position: null, band_size: null, category: null, score: 10, method: M, rubric_version: V },
      ]);
      expect(await store.listDoneDimensions(id)).toEqual(expect.arrayContaining(["sweet", "serving_temperature"]));

      await store.saveDimension(id, {
        dimension: "sweet",
        answers: [{ dishId: "B", band: "strong", position: 0, bandSize: 1, category: null, score: 8 }],
        sure: 1,
        note: null,
        method: M,
        rubricVersion: V,
      });
      expect((await answers(id)).filter((r) => r.dimension === "sweet")).toEqual([
        { dish_id: "B", dimension: "sweet", band: "strong", position: 0, band_size: 1, category: null, score: 8, method: M, rubric_version: V },
      ]);
      expect(await progress(id)).toEqual([
        { dimension: "serving_temperature", sure: 3, note: null, method: M, rubric_version: V },
        { dimension: "sweet", sure: 1, note: null, method: M, rubric_version: V },
      ]);
    });

    it("keeps the answer shape: bands, strict positions, categories only for serving temperature", async () => {
      const id = await newRater();
      const ins = (cols: string, vals: string) =>
        db.query(
          `insert into public.study_band_rank_answers (study_id, method, rubric_version, ${cols})
           values ($1, '${M}', '${V}', ${vals})`,
          [id],
        );
      for (const [cols, vals] of [
        ["dish_id, dimension, band, score", "'X', 'sweet', 'huge', 5"],
        ["dish_id, dimension, band, score", "'X', 'sweet', 'clear', 5"],
        ["dish_id, dimension, band, position, band_size, score", "'X', 'sweet', 'none', 0, 1, 0"],
        ["dish_id, dimension, band, position, band_size, score", "'X', 'sweet', 'clear', 2, 2, 5"],
        ["dish_id, dimension, band, position, band_size, score", "'X', 'sweet', 'clear', 0, 1, 11"],
        ["dish_id, dimension, band, position, band_size", "'X', 'sweet', 'clear', 0, 1"],
        ["dish_id, dimension, category, score", "'X', 'sweet', 2, 5"],
        ["dish_id, dimension, category", "'X', 'serving_temperature', 5"],
        ["dish_id, dimension, band, score", "'X', 'serving_temperature', 'none', 0"],
      ]) {
        await expect(ins(cols, vals), vals).rejects.toThrow(/check constraint/);
      }
      await ins("dish_id, dimension, band, position, band_size, score", "'X', 'sweet', 'clear', 0, 2, 6");
      await expect(
        ins("dish_id, dimension, band, position, band_size, score", "'Y', 'sweet', 'clear', 0, 2, 6"),
      ).rejects.toThrow(/duplicate key/);
      await expect(
        db.query(
          `insert into public.study_band_rank_dishes (study_id, dish_id, eaten, method) values ($1, 'X', true, 'v1')`,
          [id],
        ),
      ).rejects.toThrow(/check constraint/);
      await expect(
        db.query(
          `insert into public.study_band_rank_dimensions (study_id, dimension, sure, method, rubric_version)
           values ($1, 'sweet', 4, '${M}', '${V}')`,
          [id],
        ),
      ).rejects.toThrow(/check constraint/);
    });

    it("withdraw deletes the rater's rows in all three tables, and nothing of another rater", async () => {
      const id = await newRater();
      const other = await newRater();
      const store = supabaseBandRankStore(admin());
      for (const sid of [id, other]) {
        await store.saveDishes(sid, [{ dishId: "A", eaten: true }], M);
        await store.saveDimension(sid, {
          dimension: "umami",
          answers: [{ dishId: "A", band: "none", position: null, bandSize: null, category: null, score: 0 }],
          sure: 2,
          note: null,
          method: M,
          rubricVersion: V,
        });
      }

      await withdrawFromStudy(supabaseStudyStore(admin()), id);

      for (const table of TABLES) {
        const count = async (sid: string) =>
          Number((await db.query(`select count(*) from public.${table} where study_id = $1`, [sid])).rows[0].count);
        expect(await count(id), table).toBe(0);
        expect(await count(other), table).toBe(1);
      }
    });
  });
});
