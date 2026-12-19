/**
 * Issue #78 (AC-11-30): the onboarding components, in the rating study, ask the study's own routes under /study
 * (where the study cookie is sent), and never the AI lookup (raters have no account to keep a custom dish).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { studyFavouritesApi, studyPlaceSearch } from "./study-api";

const CARD = { favourite: { dishId: "D-1" }, name: "Dish", variantLabel: null, place: null, tileHue: 1, words: [] };

function stubFetch(body: unknown) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json(body));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("study onboarding API", () => {
  it("searches places through /study/api/search/places", async () => {
    const fetch = stubFetch({ results: [{ iso2: "JP", displayName: "Japan", flag: null }] });
    expect(await studyPlaceSearch("jap")).toEqual([{ iso2: "JP", displayName: "Japan", flag: null }]);
    expect(fetch.mock.calls[0][0]).toBe("/study/api/search/places?q=jap");
  });

  it("searches dishes through /study/api/search/dishes", async () => {
    const fetch = stubFetch({ results: [{ dishId: "D-1", name: "Dish", variantLabel: null, place: null, tier: "exact" }] });
    const answer = await studyFavouritesApi.search("dish");
    expect(answer.exact).toBe(true);
    expect(answer.results.map((r) => r.dishId)).toEqual(["D-1"]);
    expect(fetch.mock.calls[0][0]).toBe("/study/api/search/dishes?q=dish");
  });

  it("gets favourite rows through /study/api/favourites/cards, also for a newly added dish", async () => {
    const fetch = stubFetch({ cards: [CARD] });
    expect(await studyFavouritesApi.cards([{ dishId: "D-1" }])).toEqual([CARD]);
    expect(await studyFavouritesApi.addCatalog("D-1")).toEqual(CARD);
    for (const call of fetch.mock.calls) expect(call[0]).toBe("/study/api/favourites/cards");
  });

  it("never calls the AI lookup: a dish outside the catalog is not found", async () => {
    const fetch = stubFetch({});
    expect(await studyFavouritesApi.lookup("my grandmother's stew", null)).toEqual({ kind: "failed" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
