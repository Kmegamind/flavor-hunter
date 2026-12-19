import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SureLevel } from "../../features/study/annotation/rubric";
import { getCatalogSnapshot } from "../catalog/snapshot";
import { getPlaces } from "../places/places";
import { createAdminClient } from "../supabase/admin";
import type { AnnotationDeps, AnnotationDishRow, StudyAnnotationStore } from "./annotation";
import { studyEligibilityDeps } from "./eligibility-deps";
import { supabaseStudyProfileStore } from "./rating-store";
import { supabaseStudyStore } from "./supabase-store";

/**
 * Annotation mode on Supabase (issue #95): `study_annotations` (the values) and `study_annotation_dishes` (the
 * per-dish answers), both fh:study. They have no policies and no grants for the browser roles, so `client` is the
 * service-role client; every query is limited to the one study id it is given, which the caller has checked against
 * the rater's cookie.
 *
 * Saving a dish replaces its values and then writes the dish row. The dish row is what marks the dish as saved, so a
 * save that fails half-way leaves the dish unsaved and the rater sees it again; saving again replaces everything.
 */

type DishRow = { dish_id: string; eaten: boolean; sure: number | null; note: string | null };

export function supabaseStudyAnnotationStore(client: SupabaseClient): StudyAnnotationStore {
  return {
    async listDishes(studyId) {
      const { data, error } = await client
        .from("study_annotation_dishes")
        .select("dish_id, eaten, sure, note")
        .eq("study_id", studyId);
      if (error) throw new Error(`reading study annotations failed: ${error.message}`);
      return ((data ?? []) as DishRow[]).map(
        (r): AnnotationDishRow => ({ dishId: r.dish_id, eaten: r.eaten, sure: r.sure as SureLevel | null, note: r.note }),
      );
    },
    async saveDish(studyId, row, values, rubricVersion) {
      const cleared = await client.from("study_annotations").delete().eq("study_id", studyId).eq("dish_id", row.dishId);
      if (cleared.error) throw new Error(`clearing study annotation values failed: ${cleared.error.message}`);
      if (values.length > 0) {
        const { error } = await client.from("study_annotations").insert(
          values.map((v) => ({ study_id: studyId, dish_id: row.dishId, dimension: v.dimension, value: v.value })),
        );
        if (error) throw new Error(`saving study annotation values failed: ${error.message}`);
      }
      const { error } = await client.from("study_annotation_dishes").upsert(
        {
          study_id: studyId,
          dish_id: row.dishId,
          eaten: row.eaten,
          sure: row.sure,
          note: row.note,
          rubric_version: rubricVersion,
          created_at: new Date().toISOString(),
        },
        { onConflict: "study_id,dish_id" },
      );
      if (error) throw new Error(`saving a study annotation failed: ${error.message}`);
    },
  };
}

/** Annotation dependencies for one rater whose study id was checked against their cookie. */
export function appAnnotationDeps(studyId: string): AnnotationDeps {
  const client = createAdminClient();
  const profiles = supabaseStudyProfileStore(client);
  return {
    profiles,
    annotations: supabaseStudyAnnotationStore(client),
    eligibility: studyEligibilityDeps(studyId, profiles, getCatalogSnapshot, supabaseStudyStore(client).events),
    places: () => getPlaces(client),
  };
}
