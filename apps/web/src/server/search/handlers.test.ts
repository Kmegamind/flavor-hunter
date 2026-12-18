/**
 * Issue #52: the request handling behind GET /api/search/dishes and GET /api/search/places (sign-in check, query
 * checks, response shape, errors without internals). The routes only wire in the Supabase-backed dependencies.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { placeIndex } from "../places/places";
import { buildDishIndex } from "./dishes";
import { dishSearchResponse, MAX_QUERY_LENGTH, placeSearchResponse, type SearchDeps } from "./handlers";

const PLACES = placeIndex([
  { iso2: "TH", display_name: "Thailand", flag_emoji: "🇹🇭", alt_names: [] },
  { iso2: "KR", display_name: "South Korea", flag_emoji: "🇰🇷", alt_names: ["Korea"] },
]);
const DISHES = buildDishIndex(
  [
    { dish_id: "SEA-TH-001", canonical_name: "Pad thai", variant_label: null, country_code: "TH" },
    { dish_id: "EA-KR-001", canonical_name: "Bibimbap", variant_label: "Dolsot", country_code: "KR" },
    { dish_id: "XX-1", canonical_name: "Padthai stew", variant_label: null, country_code: null },
  ],
  [{ dish_id: "EA-KR-001", alias: "Hidden WorldCuisines name" }],
);

function deps(over: Partial<SearchDeps> = {}): SearchDeps {
  return {
    userId: async () => "user-1",
    homes: async () => ["TH"],
    dishIndex: async () => DISHES,
    places: async () => PLACES,
    ...over,
  };
}

const url = (path: string) => new URL(`http://localhost${path}`);

describe("dishSearchResponse", () => {
  it("returns dishes with their display data and the confidence flag", async () => {
    const res = await dishSearchResponse(url("/api/search/dishes?q=phad%20thai"), deps());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      query: "phad thai",
      confident: true,
      results: [
        {
          dishId: "SEA-TH-001",
          name: "Pad thai",
          variantLabel: null,
          place: { iso2: "TH", displayName: "Thailand", flag: "🇹🇭" },
          tier: "fuzzy_high",
        },
      ],
    });
  });

  it("uses the signed-in user's homes for country agreement", async () => {
    const homes = vi.fn(async () => ["KR"]);
    const res = await dishSearchResponse(url("/api/search/dishes?q=phad%20thai"), deps({ homes }));
    expect(homes).toHaveBeenCalledWith("user-1");
    expect(await res.json()).toMatchObject({ confident: false, results: [] });
  });

  it("returns a dish with no place, and never an alias text", async () => {
    const body = await (await dishSearchResponse(url("/api/search/dishes?q=padthai%20st"), deps())).json();
    expect(body.results).toEqual([
      { dishId: "XX-1", name: "Padthai stew", variantLabel: null, place: null, tier: "partial" },
    ]);
    const hidden = await (await dishSearchResponse(url("/api/search/dishes?q=hidden%20world"), deps())).json();
    expect(hidden.results[0]).toEqual({
      dishId: "EA-KR-001",
      name: "Bibimbap",
      variantLabel: "Dolsot",
      place: { iso2: "KR", displayName: "South Korea", flag: "🇰🇷" },
      tier: "partial",
    });
    expect(JSON.stringify(hidden)).not.toContain("Hidden WorldCuisines");
  });

  it("adds the native name when the query matched it (issue #176)", async () => {
    const thai = "ผัดไทย";
    const index = buildDishIndex(
      [{ dish_id: "SEA-TH-001", canonical_name: "Pad thai", variant_label: null, country_code: "TH" }],
      [],
      [{ dish_id: "SEA-TH-001", name: thai, lang: "th", kind: "native" }],
    );
    const body = await (
      await dishSearchResponse(url(`/api/search/dishes?q=${encodeURIComponent(thai)}`), deps({ dishIndex: async () => index }))
    ).json();
    expect(body).toEqual({
      query: thai,
      confident: true,
      results: [
        {
          dishId: "SEA-TH-001",
          name: "Pad thai",
          variantLabel: null,
          place: { iso2: "TH", displayName: "Thailand", flag: "🇹🇭" },
          tier: "alias",
          native: { name: thai, lang: "th" },
        },
      ],
    });
    const english = await (
      await dishSearchResponse(url("/api/search/dishes?q=pad%20thai"), deps({ dishIndex: async () => index }))
    ).json();
    expect(english.results[0]).not.toHaveProperty("native");
  });

  it("answers an empty list below 2 characters without reading the catalog", async () => {
    const dishIndex = vi.fn(async () => DISHES);
    const res = await dishSearchResponse(url("/api/search/dishes?q=p"), deps({ dishIndex }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ query: "p", confident: false, results: [] });
    expect(dishIndex).not.toHaveBeenCalled();
  });

  it("refuses a signed-out caller", async () => {
    const res = await dishSearchResponse(url("/api/search/dishes?q=pad"), deps({ userId: async () => null }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it(`refuses text longer than ${MAX_QUERY_LENGTH} characters`, async () => {
    const q = "a".repeat(MAX_QUERY_LENGTH + 1);
    const res = await dishSearchResponse(url(`/api/search/dishes?q=${q}`), deps());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "query_too_long" });
  });

  it("reports a failed catalog read without internals", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await dishSearchResponse(
      url("/api/search/dishes?q=pad"),
      deps({
        dishIndex: async () => {
          throw new Error("reading dishes failed: secret detail");
        },
      }),
    );
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "search_unavailable" });
    expect(text).not.toContain("secret");
    spy.mockRestore();
  });
});

describe("placeSearchResponse", () => {
  it("filters places by name and alternative names", async () => {
    const res = await placeSearchResponse(url("/api/search/places?q=korea"), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      query: "korea",
      results: [{ iso2: "KR", displayName: "South Korea", flag: "🇰🇷" }],
    });
  });

  it("lists every place with no text", async () => {
    const body = await (await placeSearchResponse(url("/api/search/places"), deps())).json();
    expect(body.results.map((p: { iso2: string }) => p.iso2)).toEqual(["KR", "TH"]);
  });

  it("refuses a signed-out caller", async () => {
    const res = await placeSearchResponse(url("/api/search/places?q=k"), deps({ userId: async () => null }));
    expect(res.status).toBe(401);
  });
});
