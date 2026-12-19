import type { FavouriteCard } from "../../onboarding/favourites/card";
import type { FavouritesApi, Suggestion } from "../../onboarding/favourites/api";
import type { PlaceOption, PlaceSearch } from "../../onboarding/home/place-search";

/**
 * What the onboarding components ask the server in the rating study (issue #78, AC-11-30): the same answers as the
 * app's routes, from the study's routes under /study (src/app/study/api/), where the rater's study cookie is sent.
 * There is no AI lookup in the study: a rater has no account to keep a custom dish, so a dish outside the catalog is
 * "not found" and the rater picks another favourite.
 */

async function getJson(url: string, signal?: AbortSignal): Promise<{ results?: unknown }> {
  const res = await fetch(url, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`${url} failed (${res.status})`);
  return (await res.json()) as { results?: unknown };
}

export const studyPlaceSearch: PlaceSearch = async (text, signal) => {
  const body = await getJson(`/study/api/search/places?q=${encodeURIComponent(text)}`, signal);
  if (!Array.isArray(body.results)) throw new Error("place search sent no results");
  return body.results as PlaceOption[];
};

async function cards(favourites: Parameters<FavouritesApi["cards"]>[0]): Promise<(FavouriteCard | null)[]> {
  const res = await fetch("/study/api/favourites/cards", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ favourites }),
  });
  if (!res.ok) throw new Error(`favourites failed: ${res.status}`);
  return ((await res.json()) as { cards: (FavouriteCard | null)[] }).cards;
}

export const studyFavouritesApi: FavouritesApi = {
  async search(query, signal) {
    const body = await getJson(`/study/api/search/dishes?q=${encodeURIComponent(query)}`, signal);
    const results = Array.isArray(body.results) ? (body.results as Suggestion[]) : [];
    return { results, exact: results.some((r) => r.tier === "exact") };
  },
  async lookup() {
    return { kind: "failed" };
  },
  async addCatalog(dishId) {
    try {
      return (await cards([{ dishId }]))[0] ?? null;
    } catch {
      return null;
    }
  },
  cards,
};
