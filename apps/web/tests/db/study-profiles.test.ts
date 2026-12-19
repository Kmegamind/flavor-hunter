/**
 * Issue #78 (AC-11-30 to AC-11-32): `study_profiles` and the study answer stores on the local Supabase stack. The
 * table is server-only like every `fh:study` table (rls-coverage.test.ts checks the rules), keeps the rater's answers,
 * sample and seed, marks completion once, and goes with the participant on withdraw.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { supabaseStudyProfileStore, supabaseStudyRatingStore } from "../../src/server/study/rating-store";
import { consentToStudy, withdrawFromStudy } from "../../src/server/study/study";
import { supabaseStudyStore } from "../../src/server/study/supabase-store";
import { apiClient, connectDb, hasStack, required, signedInClient } from "./helpers";

const DENIED = "42501"; // insufficient_privilege

describe("study_profiles", () => {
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
        expect((await client.from("study_profiles").select("*").limit(1)).error?.code).toBe(DENIED);
        expect((await client.from("study_profiles").insert({})).error?.code).toBe(DENIED);
      }
    });

    it("keeps the answers, the sample with its seed, and marks completion once", async () => {
      const id = await newRater();
      const store = supabaseStudyProfileStore(admin());
      expect(await store.read(id)).toBeNull();

      await store.save(id, { homes: ["JP"], favourites: ["A", "B", "C"], onboardingStep: 3 });
      await store.save(id, { rules: ["vegan"], skipTerms: ["cilantro"], heat: "mild", numbing: "no_numbing" });
      await store.save(id, { sample: [{ dishId: "A2", group: "home" }], sampleSeed: 2147483000 });

      const read = await store.read(id);
      expect(read).toMatchObject({
        onboardingStep: 3,
        homes: ["JP"],
        favourites: ["A", "B", "C"],
        rules: ["vegan"],
        skipTerms: ["cilantro"],
        heat: "mild",
        numbing: "no_numbing",
        sample: [{ dishId: "A2", group: "home" }],
        sampleSeed: 2147483000,
        completedAt: null,
      });
      expect(read?.consentAt).toBeTruthy();

      expect(await store.markCompleted(id)).toBe(true);
      expect(await store.markCompleted(id)).toBe(false);
    });

    it("refuses an unknown rule, a bad place code and a sample without its seed", async () => {
      const id = await newRater();
      for (const sql of [
        "insert into public.study_profiles (study_id, rules) values ($1, array['no_onions'])",
        "insert into public.study_profiles (study_id, homes) values ($1, array['japan'])",
        `insert into public.study_profiles (study_id, sample) values ($1, '[]'::jsonb)`,
      ]) {
        await expect(db.query(sql, [id])).rejects.toThrow(/check constraint/);
      }
    });

    it("withdraw deletes the rater's profile and ratings, and nothing of another rater", async () => {
      const id = await newRater();
      const other = await newRater();
      const profiles = supabaseStudyProfileStore(admin());
      const ratings = supabaseStudyRatingStore(admin());
      for (const sid of [id, other]) {
        await profiles.save(sid, { homes: ["NL"] });
        await ratings.upsert(sid, { dishId: "A", eaten: false, rating: null, wouldTry: null });
        await ratings.upsert(sid, { dishId: "A", eaten: false, rating: null, wouldTry: "maybe" });
      }
      expect(await ratings.list(id)).toEqual([{ dishId: "A", eaten: false, rating: null, wouldTry: "maybe" }]);

      await withdrawFromStudy(supabaseStudyStore(admin()), id);

      expect(await profiles.read(id)).toBeNull();
      expect(await ratings.list(id)).toEqual([]);
      expect((await profiles.read(other))?.homes).toEqual(["NL"]);
    });
  });
});
