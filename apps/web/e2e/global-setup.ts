/**
 * Playwright global setup (issue #55): a few `places` rows in the local Supabase stack, so the onboarding home
 * picker has something to list. The stack starts with empty catalog tables (the pipeline publishes the real ones),
 * and the app server keeps a places read for 10 minutes (src/server/places/places.ts), so the rows must be there
 * before any test opens step 1. Rows that already exist (a stack with a published catalog) are left alone; only
 * the rows added here are removed afterwards. Without a local stack this does nothing.
 *
 * Names follow the Passport naming rule (06, AC-06-12): "Chinese Taipei", "Hong Kong, China", "Macao, China".
 */
import pg from "pg";

const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function isLocal(url: string | undefined): boolean {
  try {
    return !!url && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** iso2, display name, display name source, flag (as escapes), alternative names. */
const E2E_PLACES: readonly (readonly [string, string, string, string, readonly string[]])[] = [
  ["TW", "Chinese Taipei", "place_overrides", "\u{1F1F9}\u{1F1FC}", ["Taiwan"]],
  ["HK", "Hong Kong, China", "place_overrides", "\u{1F1ED}\u{1F1F0}", ["Hong Kong"]],
  ["MO", "Macao, China", "place_overrides", "\u{1F1F2}\u{1F1F4}", ["Macao", "Macau"]],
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
  } finally {
    await db.end();
  }
  return async () => {
    if (added.length === 0) return;
    const down = new pg.Client({ connectionString: DB_URL });
    await down.connect();
    try {
      await down.query("delete from public.places where iso2 = any ($1::text[])", [added]);
    } finally {
      await down.end();
    }
  };
}
