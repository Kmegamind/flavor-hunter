/**
 * Issue #56: POST /api/favourites (a catalog dish was added: favourite_added with source "catalog", AC-01-11) and
 * POST /api/favourites/cards (the rows for saved favourites: name, place, up to 3 flavour words).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FLAVOUR_DIMENSIONS, type FlavourDimension, type FlavourVector } from "../../engine/types";
import { placeIndex } from "../places/places";
import type { CustomDish } from "../repos/onboarding";
import { tileHue } from "../../features/onboarding/favourites/card";
import { addFavouriteResponse, favouriteCardsResponse, type FavouritesDeps } from "./favourites";

const flavour = (over: Partial<Record<FlavourDimension, number>> = {}): FlavourVector =>
  ({ ...Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.1])), ...over }) as FlavourVector;

const PLACES = placeIndex([
  { iso2: "PH", display_name: "Philippines", flag_emoji: "PH-flag", alt_names: [] },
  { iso2: "TW", display_name: "Chinese Taipei", flag_emoji: "TW-flag", alt_names: [] },
]);
const ADOBO = {
  dishId: "SEA-PH-001",
  name: "Adobo",
  variantLabel: "Chicken",
  countryCode: "PH",
  region: "Southeast Asia",
  flavour: flavour({ sour_citrus: 0.9, allium_pungent: 0.8, salty: 0.7 }),
};
const CUSTOM_ID = "6f1c2a52-8a7b-4c35-9d0e-6d8a3a1b2c3d";
const CUSTOM: CustomDish = {
  id: CUSTOM_ID,
  name: "Grandma soup",
  countryCode: null,
  flavourGrammar: { base: [], body: [], accent: [] },
  flavour: flavour({ richness: 0.8 }),
  source: "llm_lookup",
  createdAt: "2026-12-18T00:00:00.000Z",
};

function deps(over: Partial<FavouritesDeps> = {}): FavouritesDeps {
  return {
    userId: async () => "user-1",
    catalogDishes: async (ids) => [ADOBO].filter((d) => ids.includes(d.dishId)),
    customDishes: async (_user, ids) => [CUSTOM].filter((d) => ids.includes(d.id)),
    places: async () => PLACES,
    logEvent: vi.fn(async () => {}),
    ...over,
  };
}

const post = (body: unknown) =>
  new Request("http://localhost/api/favourites", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const ADOBO_CARD = {
  favourite: { dishId: "SEA-PH-001" },
  name: "Adobo",
  variantLabel: "Chicken",
  place: { iso2: "PH", displayName: "Philippines", flag: "PH-flag" },
  tileHue: tileHue("PH"),
  words: ["Tangy", "Garlicky", "Salty"],
};

describe("addFavouriteResponse", () => {
  it("returns the row for a catalog dish and logs favourite_added with source catalog", async () => {
    const d = deps();
    const res = await addFavouriteResponse(post({ dishId: "SEA-PH-001" }), d);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ card: ADOBO_CARD });
    expect(d.logEvent).toHaveBeenCalledWith("user-1", "favourite_added", { source: "catalog" });
  });

  it("still returns the row when the event cannot be written", async () => {
    const d = deps({ logEvent: vi.fn(async () => Promise.reject(new Error("db down"))) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await addFavouriteResponse(post({ dishId: "SEA-PH-001" }), d);
    expect(res.status).toBe(200);
  });

  it("answers 404 for a dish the catalog does not have, and logs nothing", async () => {
    const d = deps();
    const res = await addFavouriteResponse(post({ dishId: "XX-404" }), d);
    expect(res.status).toBe(404);
    expect(d.logEvent).not.toHaveBeenCalled();
  });

  it("refuses signed-out users and bad input", async () => {
    expect((await addFavouriteResponse(post({ dishId: "SEA-PH-001" }), deps({ userId: async () => null }))).status).toBe(
      401,
    );
    for (const body of ["not json", { dishId: 7 }, { dishId: "has space" }, {}]) {
      expect((await addFavouriteResponse(post(body), deps())).status).toBe(400);
    }
  });

  it("answers 503 without internals when the catalog cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await addFavouriteResponse(
      post({ dishId: "SEA-PH-001" }),
      deps({ catalogDishes: async () => Promise.reject(new Error("secret detail")) }),
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret detail");
  });
});

describe("favouriteCardsResponse", () => {
  it("returns a row per favourite in order: catalog and the user's own looked-up dish", async () => {
    const res = await favouriteCardsResponse(
      post({ favourites: [{ customDishId: CUSTOM_ID }, { dishId: "SEA-PH-001" }] }),
      deps(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      cards: [
        {
          favourite: { customDishId: CUSTOM_ID },
          name: "Grandma soup",
          variantLabel: null,
          place: null,
          tileHue: tileHue("Grandma soup"),
          words: ["Rich"],
        },
        ADOBO_CARD,
      ],
    });
  });

  it("answers null for a favourite it cannot find (removed from the catalog, or another user's dish)", async () => {
    const res = await favouriteCardsResponse(
      post({ favourites: [{ dishId: "XX-404" }, { customDishId: "00000000-0000-4000-8000-000000000000" }] }),
      deps(),
    );
    expect(await res.json()).toEqual({ cards: [null, null] });
  });

  it("never logs an event (reading rows back is not adding a favourite)", async () => {
    const d = deps();
    await favouriteCardsResponse(post({ favourites: [{ dishId: "SEA-PH-001" }] }), d);
    expect(d.logEvent).not.toHaveBeenCalled();
  });

  it("refuses more than 3 favourites and malformed ones", async () => {
    const four = Array.from({ length: 4 }, () => ({ dishId: "SEA-PH-001" }));
    for (const body of [{ favourites: four }, { favourites: [{ customDishId: "not-a-uuid" }] }, { favourites: "x" }]) {
      expect((await favouriteCardsResponse(post(body), deps())).status).toBe(400);
    }
  });

  it("maps Chinese Taipei like every place; the shared PlaceMark hides its flag (DESIGN 5 place marks)", async () => {
    const res = await favouriteCardsResponse(
      post({ favourites: [{ dishId: "EA-TW-001" }] }),
      deps({ catalogDishes: async () => [{ ...ADOBO, dishId: "EA-TW-001", countryCode: "TW" }] }),
    );
    const { cards } = (await res.json()) as { cards: { place: unknown }[] };
    expect(cards[0].place).toEqual({ iso2: "TW", displayName: "Chinese Taipei", flag: "TW-flag" });
  });
});
