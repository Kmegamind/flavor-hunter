import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { BandKey } from "../../features/study/annotation/band-rank";
import { getCatalogSnapshot } from "../catalog/snapshot";
import { getPlaces } from "../places/places";
import { createAdminClient } from "../supabase/admin";
import type { BandRankDeps, BandRankStore, StoredBandAnswer } from "./band-rank";
import { studyEligibilityDeps } from "./eligibility-deps";
import { supabaseStudyProfileStore } from "./rating-store";
import { supabaseStudyStore } from "./supabase-store";

/**
 * Band-and-rank annotation on Supabase (owner decision 2026-12-20; supabase/migrations/20261220120000_study_band_rank.sql):
 * study_band_rank_dishes, study_band_rank_answers and study_band_rank_dimensions, all fh:study. They have no policies
 * and no grants for the browser roles, so `client` is the service-role client; every query is limited to the one
 * study id it is given, which the caller has checked against the rater's cookie.
 *
 * Saving a dimension replaces its answers and then writes the dimension row. The dimension row is what marks it
 * finished, so a save that fails half-way leaves it unfinished and the rater sees it again; saving again replaces all.
 */

type AnswerRow = {
  study_id: string;
  dish_id: string;
  dimension: string;
  band: BandKey | null;
  position: number | null;
  band_size: number | null;
  category: number | null;
  score: number | null;
  method: string;
  rubric_version: string;
};

export function supabaseBandRankStore(client: SupabaseClient): BandRankStore {
  return {
    async listDishes(studyId) {
      const { data, error } = await client
        .from("study_band_rank_dishes")
        .select("dish_id, eaten")
        .eq("study_id", studyId);
      if (error) throw new Error(`reading study dishes failed: ${error.message}`);
      return ((data ?? []) as { dish_id: string; eaten: boolean }[]).map((r) => ({ dishId: r.dish_id, eaten: r.eaten }));
    },
    async saveDishes(studyId, rows, method) {
      if (rows.length === 0) return;
      const { error } = await client.from("study_band_rank_dishes").upsert(
        rows.map((r) => ({ study_id: studyId, dish_id: r.dishId, eaten: r.eaten, method })),
        { onConflict: "study_id,dish_id" },
      );
      if (error) throw new Error(`saving study dishes failed: ${error.message}`);
    },
    async listDoneDimensions(studyId) {
      const { data, error } = await client
        .from("study_band_rank_dimensions")
        .select("dimension")
        .eq("study_id", studyId);
      if (error) throw new Error(`reading study progress failed: ${error.message}`);
      return ((data ?? []) as { dimension: string }[]).map((r) => r.dimension);
    },
    async saveDimension(studyId, { dimension, answers, sure, note, method, rubricVersion }) {
      const cleared = await client
        .from("study_band_rank_answers")
        .delete()
        .eq("study_id", studyId)
        .eq("dimension", dimension);
      if (cleared.error) throw new Error(`clearing study answers failed: ${cleared.error.message}`);
      if (answers.length > 0) {
        const rows: AnswerRow[] = answers.map((a: StoredBandAnswer) => ({
          study_id: studyId,
          dish_id: a.dishId,
          dimension,
          band: a.band,
          position: a.position,
          band_size: a.bandSize,
          category: a.category,
          score: a.score,
          method,
          rubric_version: rubricVersion,
        }));
        const { error } = await client.from("study_band_rank_answers").insert(rows);
        if (error) throw new Error(`saving study answers failed: ${error.message}`);
      }
      const { error } = await client.from("study_band_rank_dimensions").upsert(
        {
          study_id: studyId,
          dimension,
          sure,
          note,
          method,
          rubric_version: rubricVersion,
          completed_at: new Date().toISOString(),
        },
        { onConflict: "study_id,dimension" },
      );
      if (error) throw new Error(`saving study progress failed: ${error.message}`);
    },
  };
}

/** Band-and-rank dependencies for one rater whose study id was checked against their cookie. */
export function appBandRankDeps(studyId: string): BandRankDeps {
  const client = createAdminClient();
  const profiles = supabaseStudyProfileStore(client);
  return {
    profiles,
    store: supabaseBandRankStore(client),
    eligibility: studyEligibilityDeps(studyId, profiles, getCatalogSnapshot, supabaseStudyStore(client).events),
    places: () => getPlaces(client),
  };
}
