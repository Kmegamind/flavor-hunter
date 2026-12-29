import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getCatalogSnapshot, type CatalogSnapshot } from "../../catalog/snapshot";
import { getEligibleDishes } from "../../eligibility/service";
import { supabaseEligibilityDeps } from "../../eligibility/supabase-deps";
import { logEvent } from "../../events/log-event";
import { supabaseEventStore } from "../../events/supabase-store";
import { getPlaces } from "../../places/places";
import { createServerSupabaseClient } from "../../supabase/server";
import { withAiCallEvent } from "../lookup/lookup";
import { runJudged } from "../reasons/reasons";
import { runAiCall } from "../run";
import { supabaseAiDeps } from "../supabase-deps";
import { CATALOG_NATIVE_SOURCES, type CatalogNativeName, type CatalogNativeSource, type EnrichDeps } from "./enrich";

/**
 * Enrichment dependencies on a Supabase client acting as the signed-in user. Which dishes may be enriched comes from
 * getEligibleDishes(userId, "swipe") alone (AC-07-17). The AI call goes through runAiCall (session, rate limit, time
 * limit, schema, `ai_calls` row and `ai_call` event, the outcome judged by ./enrich.ts); the per-dish shared cache is
 * the same `ai_cache` store runAiCall uses (secret-key client, no user id).
 */
export function supabaseEnrichDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
): EnrichDeps {
  const eligibility = supabaseEligibilityDeps(client, catalog);
  const store = supabaseEventStore(client);
  const writeEvent = async (userId: string, eventName: string, props: Record<string, unknown>) => {
    await logEvent(store, { userId, eventName, props });
  };
  const ai = supabaseAiDeps(client);
  const logRow = withAiCallEvent(ai.log, writeEvent);
  return {
    userId: () => eligibility.sessionUserId(),
    async eligibleDishes(userId) {
      const eligible = await getEligibleDishes(userId, "swipe", eligibility);
      return new Map([...eligible.dishById].map(([id, e]) => [id, e.dish]));
    },
    async catalogNativeNames(dishIds) {
      const { data, error } = await client
        .from("dish_search_names")
        .select("dish_id, name, lang, source, native_rank")
        .eq("kind", "native")
        .in("dish_id", [...dishIds]);
      // Native names are an extra: without them the card shows the English name (and a generated one may fill in).
      if (error) {
        console.warn(`dish_search_names read failed (${error.code ?? "unknown"}); enriching without catalog native names`);
        return new Map();
      }
      const out = new Map<string, CatalogNativeName[]>();
      for (const r of data ?? []) {
        const source = r.source as string;
        if (!(CATALOG_NATIVE_SOURCES as readonly string[]).includes(source)) continue;
        const list = out.get(r.dish_id as string) ?? [];
        const rank = r.native_rank as number | null | undefined;
        list.push({
          name: r.name as string,
          lang: (r.lang as string | null) ?? null,
          source: source as CatalogNativeSource,
          // AC-08-27: the published display order (null on rows published before issue 365)
          nativeRank: typeof rank === "number" ? rank : null,
        });
        out.set(r.dish_id as string, list);
      }
      return out;
    },
    places: () => getPlaces(client),
    cache: ai.cache,
    now: () => new Date(),
    ai: (request, judge, unchecked) => runJudged((log) => runAiCall(request, { ...ai, log }), logRow, judge, unchecked),
    async logCacheHit(userId, model) {
      await logRow({ userId, kind: "enrich", outcome: "ok", latencyMs: 0, model, tokensIn: null, tokensOut: null, cached: true });
    },
  };
}

export async function requestEnrichDeps(): Promise<EnrichDeps> {
  return supabaseEnrichDeps(await createServerSupabaseClient());
}
