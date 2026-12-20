/**
 * Playwright global setup (issue #55): a few `places` rows in the local Supabase stack, so the onboarding home
 * picker has something to list. The stack starts with empty catalog tables (the pipeline publishes the real ones),
 * and the app server keeps a places read for 10 minutes (src/server/places/places.ts), so the rows must be there
 * before any test opens step 1. Rows that already exist (a stack with a published catalog) are left alone; only
 * the rows added here are removed afterwards. Without a local stack this does nothing.
 *
 * One made-up place ("XT") has no flag, so the location-icon place mark is covered too (AC-06-12).
 *
 * Issue #62: "Build my taste" builds the profile from the catalog snapshot, which needs an active `engine_config`
 * row. When the stack has none, one is added with the default configuration and removed afterwards.
 *
 * Issue #95: the annotation study's dishes (e2e/study-annotation-seed.ts), before the first request reads the catalog.
 */
import pg from "pg";

import { DEFAULT_ENGINE_CONFIG } from "../src/engine/profile/config";
import { removeAnnotationDishes, seedAnnotationDishes } from "./study-annotation-seed";

const E2E_ENGINE_VERSION = "e2e-default";

const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function isLocal(url: string | undefined): boolean {
  try {
    return !!url && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** iso2, display name, display name source, flag (as escapes; null = none), alternative names. */
const E2E_PLACES: readonly (readonly [string, string, string, string | null, readonly string[]])[] = [
  ["XT", "Testland, North", "place_overrides", null, ["Testland"]],
  ["NL", "Netherlands", "iso_3166", "\u{1F1F3}\u{1F1F1}", ["Holland"]],
  ["KR", "South Korea", "place_overrides", "\u{1F1F0}\u{1F1F7}", ["Korea", "Republic of Korea"]],
  ["JP", "Japan", "iso_3166", "\u{1F1EF}\u{1F1F5}", []],
  ["MX", "Mexico", "iso_3166", "\u{1F1F2}\u{1F1FD}", []],
  ["IT", "Italy", "iso_3166", "\u{1F1EE}\u{1F1F9}", []],
];

export default async function globalSetup(): Promise<(() => Promise<void>) | void> {
  if (!isLocal(process.env.NEXT_PUBLIC_SUPABASE_URL) || !isLocal(DB_URL)) return;
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const added: string[] = [];
  let addedEngineConfig = false;
  let addedDishes: string[] = [];
  try {
    for (const [iso2, name, source, flag, alts] of E2E_PLACES) {
      const { rowCount } = await db.query(
        `insert into public.places (iso2, display_name, display_name_source, flag_emoji, cuisine_region, alt_names,
                                    n_catalog_dishes, n_catalog_mains, n_wc_dishes, n_wd_items)
         values ($1, $2, $3, $4, null, $5, 0, 0, null, null)
         on conflict do nothing`,
        [iso2, name, source, flag, alts],
      );
      if (rowCount) added.push(iso2);
    }
    const active = await db.query("select 1 from public.engine_config where is_active");
    if (active.rowCount === 0) {
      const { rowCount } = await db.query(
        `insert into public.engine_config (version, config, is_active) values ($1, $2, true) on conflict do nothing`,
        [E2E_ENGINE_VERSION, JSON.stringify({ ...DEFAULT_ENGINE_CONFIG, version: E2E_ENGINE_VERSION })],
      );
      addedEngineConfig = !!rowCount;
    }
    addedDishes = await seedAnnotationDishes(db);
  } finally {
    await db.end();
  }
  return async () => {
    if (added.length === 0 && !addedEngineConfig && addedDishes.length === 0) return;
    const down = new pg.Client({ connectionString: DB_URL });
    await down.connect();
    try {
      await removeAnnotationDishes(down, addedDishes);
      await down.query("delete from public.places where iso2 = any ($1::text[])", [added]);
      if (addedEngineConfig) await down.query("delete from public.engine_config where version = $1", [E2E_ENGINE_VERSION]);
    } finally {
      await down.end();
    }
  };
}
