import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { DietaryRule, HeatLevel, NumbingSetting } from "../../engine/types";
import { getCatalogSnapshot } from "../catalog/snapshot";
import { getPlaces } from "../places/places";
import { cached, CATALOG_TTL_MS, readOptional } from "../search/catalog";
import { createAdminClient } from "../supabase/admin";
import { studyEligibilityDeps } from "./eligibility-deps";
import type { StudyProfile, StudyProfilePatch, StudyProfileStore } from "./profile";
import type { RatingDeps, StudyRating, StudyRatingRow, StudyRatingStore, WouldTry } from "./rating";
import type { SampleEntry } from "./sample";
import { supabaseStudyStore } from "./supabase-store";

/**
 * The rating study's answers on Supabase (issue #78): `study_profiles` and `study_ratings` (fh:study). They have no
 * policies and no grants for the browser roles, so `client` is the service-role client; every query is limited to
 * the one study id it is given, which the caller has checked against the rater's cookie.
 */

type ProfileRow = {
  onboarding_step: number;
  homes: string[];
  favourites: string[];
  rules: string[];
  skip_terms: string[];
  heat: string | null;
  numbing: string | null;
  onboarding_done_at: string | null;
  sample: { dish_id: string; group: SampleEntry["group"] }[] | null;
  sample_seed: number | string | null;
  completed_at: string | null;
};

const PROFILE_COLUMNS =
  "onboarding_step, homes, favourites, rules, skip_terms, heat, numbing, onboarding_done_at, sample, sample_seed, " +
  "completed_at";

function patchToRow(patch: StudyProfilePatch): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (patch.onboardingStep !== undefined) row.onboarding_step = patch.onboardingStep;
  if (patch.homes !== undefined) row.homes = patch.homes;
  if (patch.favourites !== undefined) row.favourites = patch.favourites;
  if (patch.rules !== undefined) row.rules = patch.rules;
  if (patch.skipTerms !== undefined) row.skip_terms = patch.skipTerms;
  if (patch.heat !== undefined) row.heat = patch.heat;
  if (patch.numbing !== undefined) row.numbing = patch.numbing;
  if (patch.onboardingDoneAt !== undefined) row.onboarding_done_at = patch.onboardingDoneAt;
  if (patch.sample !== undefined) {
    row.sample = patch.sample?.map((e) => ({ dish_id: e.dishId, group: e.group })) ?? null;
    row.sampled_at = patch.sample ? new Date().toISOString() : null;
  }
  if (patch.sampleSeed !== undefined) row.sample_seed = patch.sampleSeed;
  return row;
}

export function supabaseStudyProfileStore(client: SupabaseClient): StudyProfileStore {
  return {
    async read(studyId): Promise<StudyProfile | null> {
      const [profile, participant] = await Promise.all([
        client.from("study_profiles").select(PROFILE_COLUMNS).eq("study_id", studyId).maybeSingle(),
        client.from("study_participants").select("consent_at").eq("study_id", studyId).maybeSingle(),
      ]);
      if (profile.error) throw new Error(`reading study answers failed: ${profile.error.message}`);
      if (participant.error) throw new Error(`reading a study participant failed: ${participant.error.message}`);
      const row = profile.data as ProfileRow | null;
      if (!row || !participant.data) return null;
      return {
        consentAt: (participant.data as { consent_at: string }).consent_at,
        onboardingStep: row.onboarding_step,
        homes: row.homes,
        favourites: row.favourites,
        rules: row.rules as DietaryRule[],
        skipTerms: row.skip_terms,
        heat: row.heat as HeatLevel | null,
        numbing: row.numbing as NumbingSetting | null,
        onboardingDoneAt: row.onboarding_done_at,
        sample: row.sample?.map((e) => ({ dishId: e.dish_id, group: e.group })) ?? null,
        sampleSeed: row.sample_seed === null ? null : Number(row.sample_seed),
        completedAt: row.completed_at,
      };
    },
    async save(studyId, patch) {
      const row = { study_id: studyId, ...patchToRow(patch), updated_at: new Date().toISOString() };
      const { error } = await client.from("study_profiles").upsert(row, { onConflict: "study_id" });
      if (error) throw new Error(`saving study answers failed: ${error.message}`);
    },
    async markCompleted(studyId) {
      const { data, error } = await client
        .from("study_profiles")
        .update({ completed_at: new Date().toISOString() })
        .eq("study_id", studyId)
        .is("completed_at", null)
        .select("study_id");
      if (error) throw new Error(`marking the study complete failed: ${error.message}`);
      return (data ?? []).length > 0;
    },
  };
}

type RatingRow = { dish_id: string; eaten: boolean; rating: string | null; would_try: string | null };

export function supabaseStudyRatingStore(client: SupabaseClient): StudyRatingStore {
  return {
    async list(studyId) {
      const { data, error } = await client
        .from("study_ratings")
        .select("dish_id, eaten, rating, would_try")
        .eq("study_id", studyId);
      if (error) throw new Error(`reading study ratings failed: ${error.message}`);
      return ((data ?? []) as RatingRow[]).map(
        (r): StudyRatingRow => ({
          dishId: r.dish_id,
          eaten: r.eaten,
          rating: r.rating as StudyRating | null,
          wouldTry: r.would_try as WouldTry | null,
        }),
      );
    },
    async upsert(studyId, r) {
      const row = { study_id: studyId, dish_id: r.dishId, eaten: r.eaten, rating: r.rating, would_try: r.wouldTry };
      const { error } = await client.from("study_ratings").upsert(row, { onConflict: "study_id,dish_id" });
      if (error) throw new Error(`saving a study rating failed: ${error.message}`);
    },
  };
}

type RefRow = { dish_id: string; is_best_for_dish: boolean; wd_sitelinks: number | null };

let refsReader: SupabaseClient | null = null;
const loadKnownness = cached(async () => {
  const rows = await readOptional<RefRow>(refsReader!, "dish_external_refs", "dish_id, is_best_for_dish, wd_sitelinks", [
    "ref_key",
  ]);
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.is_best_for_dish || r.wd_sitelinks === null) continue;
    out.set(r.dish_id, Math.max(out.get(r.dish_id) ?? 0, Number(r.wd_sitelinks)));
  }
  return out as ReadonlyMap<string, number>;
}, CATALOG_TTL_MS);

/** Rating dependencies for one rater whose study id was checked against their cookie. */
export function appRatingDeps(studyId: string): RatingDeps {
  const client = createAdminClient();
  const profiles = supabaseStudyProfileStore(client);
  const events = supabaseStudyStore(client).events;
  return {
    profiles,
    ratings: supabaseStudyRatingStore(client),
    eligibility: studyEligibilityDeps(studyId, profiles, getCatalogSnapshot, events),
    knownness: () => {
      refsReader = client;
      return loadKnownness();
    },
    places: () => getPlaces(client),
    events,
  };
}
