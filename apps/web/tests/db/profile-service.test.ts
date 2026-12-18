/**
 * Issue #51: the profile service (src/server/profile/) on the local Supabase stack, through the Data API as signed-in
 * users (row level security applies): loads homes (with their cuisine region from `places`), favourites, heat and
 * signals, replays them, and stores taste_profile_snapshots with the previous one for "Changed".
 * The catalog (dish flavours, region priors, engine config) is passed in, as the app passes its catalog snapshot.
 * Skipped without a stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { flavour, priorRows } from "../../src/engine/profile/test-fixtures";
import type { FlavourVector } from "../../src/engine/types";
import {
  buildUserProfile,
  readProfile,
  rebuildProfile,
  supabaseProfileStore,
  type ProfileCatalog,
} from "../../src/server/profile/profile-service";
import { saveFavourites, saveHeat, saveHomes } from "../../src/server/repos/onboarding";
import { recordSignal, undoSignal } from "../../src/server/signals/signals";
import { connectDb, hasStack, insertAsOwner, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const PLACE = "XP"; // ISO 3166 user-assigned range: never a real place
const REGION = "Profile Test Region";
const RAMEN = "EA-JP-044/ref";
const MAPO = "EA-CN-112/ref";
const TABLES = ["user_homes", "user_favourites", "user_heat", "user_signals", "taste_profile_snapshots"];

const catalog: ProfileCatalog = {
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishById: new Map<string, { flavour: FlavourVector }>([
    [RAMEN, { flavour: flavour({ umami: 0.9, richness: 0.8, salty: 0.7 }) }],
    [MAPO, { flavour: flavour({ chili_heat: 0.9, umami: 0.7, richness: 0.6 }) }],
  ]),
  regionPriors: priorRows(REGION, 0.45),
};

const PLACE_ROW = {
  iso2: PLACE, display_name: "Profile Test Land", display_name_source: "place_overrides", flag_emoji: "🇽🇵",
  cuisine_region: REGION, alt_names: [], n_catalog_dishes: 0, n_catalog_mains: 0, n_wc_dishes: 0, n_wd_items: 0,
};

describe("profile service", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = async () => {
      for (const t of TABLES) await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
    };

    /** The same onboarding answers for both users. */
    async function onboard(client: SupabaseClient, userId: string) {
      await saveHomes(client, userId, [PLACE]);
      await saveFavourites(client, userId, [{ dishId: RAMEN }]);
      await saveHeat(client, userId, { heat: "hot", numbing: "a_little" });
    }

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      await clear();
      await db.query("delete from public.places where iso2 = $1", [PLACE]);
      await insertAsOwner(db, { schema: "public", name: "places", qualified: "public.places" }, PLACE_ROW);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) {
        await clear();
        await db.query("delete from public.places where iso2 = $1", [PLACE]);
      }
      await db?.end();
    });

    it("undoing a signal then rebuilding equals never recording it", async () => {
      await Promise.all([onboard(asA, A), onboard(asB, B)]);

      // A records two signals and undoes one; B only ever records the one A kept.
      await recordSignal(asA, A, { kind: "positive", dishId: MAPO, source: "swipe" });
      const undone = await recordSignal(asA, A, { kind: "too_much", dishId: MAPO, dimension: "chili_heat", source: "card" });
      expect(await undoSignal(asA, A, undone.id)).not.toBeNull();
      await recordSignal(asB, B, { kind: "positive", dishId: MAPO, source: "swipe" });

      const a = (await rebuildProfile(supabaseProfileStore(asA, A), catalog, "feedback")).current.snapshot;
      const b = (await rebuildProfile(supabaseProfileStore(asB, B), catalog, "feedback")).current.snapshot;
      expect(a.dimensions).toEqual(b.dimensions);
      expect(a.appliedSignalIds).toHaveLength(1);
      expect(a.appliedSignalIds).not.toContain(undone.id);
      // The home's cuisine region came from `places`, so no dimension fell back to the neutral prior.
      expect(a.priorFallbackDimensions).toEqual([]);

      // While the signal stood the profile was different, and replaying asOf before the undo still sees it.
      const store = supabaseProfileStore(asA, A);
      const before = await buildUserProfile(store, catalog, { asOf: undone.createdAt });
      expect(before.appliedSignalIds).toContain(undone.id);
      expect(before.dimensions.chili_heat).not.toEqual(a.dimensions.chili_heat);
    });

    it("stores snapshots through RLS and returns the previous one for 'Changed'", async () => {
      await onboard(asA, A);
      const store = supabaseProfileStore(asA, A);

      const first = await rebuildProfile(store, catalog, "onboarding");
      expect(first.previous).toBeNull();
      await recordSignal(asA, A, { kind: "positive", dishId: MAPO, source: "swipe" });
      const second = await rebuildProfile(store, catalog, "swipe");
      expect(second.previous?.id).toBe(first.current.id);
      expect(second.current.snapshot.dimensions).not.toEqual(first.current.snapshot.dimensions);

      const { rows } = await db.query(
        "select user_id, trigger, engine_version from public.taste_profile_snapshots where user_id = any ($1::uuid[]) order by created_at",
        [[A, B]],
      );
      expect(rows).toEqual([
        { user_id: A, trigger: "onboarding", engine_version: DEFAULT_ENGINE_CONFIG.version },
        { user_id: A, trigger: "swipe", engine_version: DEFAULT_ENGINE_CONFIG.version },
      ]);

      const state = await readProfile(store);
      expect(state.current?.id).toBe(second.current.id);
      expect(state.previous?.id).toBe(first.current.id);
      // B sees none of A's data: B's store reads B's (empty) rows only.
      expect(await readProfile(supabaseProfileStore(asB, B))).toEqual({ current: null, previous: null });
      expect(await readProfile(supabaseProfileStore(asB, A))).toEqual({ current: null, previous: null });
    });
  });
});
