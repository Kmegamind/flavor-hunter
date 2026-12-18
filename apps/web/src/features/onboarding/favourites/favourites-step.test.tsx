// @vitest-environment jsdom
/**
 * Issue #56: onboarding step 2 "Your top 3 dishes" (AC-01-10..15) with a fake API (search, lookup, catalog add,
 * rows for saved favourites).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS, type FavouriteAnswer, type OnboardingAnswers } from "../flow/answers";
import type { FavouriteCard } from "./card";
import type { FavouritesApi, LookupAnswer, Suggestion } from "./api";
import { FavouritesStep } from "./favourites-step";

afterEach(cleanup);
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

const PH = { iso2: "PH", displayName: "Philippines", flag: "PH-flag" };
const suggestion = (dishId: string, name: string, tier: Suggestion["tier"] = "partial"): Suggestion => ({
  dishId,
  name,
  variantLabel: null,
  place: PH,
  tier,
});
const card = (favourite: FavouriteAnswer, name: string, words: string[] = []): FavouriteCard => ({
  favourite,
  name,
  variantLabel: null,
  place: PH,
  tileHue: 10,
  words,
});

function fakeApi(over: Partial<FavouritesApi> = {}): FavouritesApi {
  return {
    search: vi.fn(async (q: string) => ({
      results: [
        suggestion("D1", "Sinigang"),
        suggestion("D2", "Sinigang na baboy"),
        suggestion("D3", "Sisig"),
        suggestion("D4", "Silog"),
        suggestion("D5", "Siopao"),
      ].filter((s) => s.name.toLowerCase().startsWith(q.toLowerCase().slice(0, 2))),
      exact: false,
    })),
    lookup: vi.fn(async (): Promise<LookupAnswer> => ({ kind: "failed" })),
    addCatalog: vi.fn(async (dishId: string) => card({ dishId }, `Dish ${dishId}`, ["Sour", "Savory"])),
    cards: vi.fn(async (favourites: readonly FavouriteAnswer[]) =>
      favourites.map((f) => card(f, "dishId" in f ? `Dish ${f.dishId}` : "My dish")),
    ),
    ...over,
  };
}

/** Renders the step the way the flow shell does: the shell keeps the answers and passes them back in. */
function setup(api: FavouritesApi, initial: OnboardingAnswers = DEFAULT_ANSWERS) {
  const onChange = vi.fn();
  function Shell() {
    const [answers, setAnswers] = useState(initial);
    return (
      <FavouritesStep
        answers={answers}
        onChange={(patch) => {
          onChange(patch);
          setAnswers((a) => ({ ...a, ...patch }));
        }}
        api={api}
      />
    );
  }
  render(<Shell />);
  return { onChange, lastFavourites: () => onChange.mock.calls.at(-1)?.[0].favourites as FavouriteAnswer[] };
}

const searchBox = () => screen.queryByRole("searchbox", { name: "Search dishes" });

async function type(text: string) {
  await act(async () => {
    fireEvent.change(searchBox()!, { target: { value: text } });
    await vi.advanceTimersByTimeAsync(400);
  });
}

async function click(el: HTMLElement) {
  await act(async () => {
    fireEvent.click(el);
    await vi.advanceTimersByTimeAsync(10);
  });
}

describe("FavouritesStep", () => {
  it("shows nothing under the field for 1 character; from 2, up to 5 suggestions and a Find row (AC-01-10)", async () => {
    const api = fakeApi();
    setup(api);
    await type("s");
    expect(api.search).not.toHaveBeenCalled();
    await type("si");
    const list = screen.getByRole("list", { name: "Suggestions" });
    const rows = within(list).getAllByRole("button");
    expect(rows).toHaveLength(6);
    expect(rows[0].textContent).toContain("Sinigang");
    expect(rows[0].textContent).toContain("Philippines");
    expect(rows[5].textContent).toContain("Find “si”");
  });

  it("hides the Find row when a suggestion is an exact match", async () => {
    setup(fakeApi({ search: vi.fn(async () => ({ results: [suggestion("D1", "Adobo", "exact")], exact: true })) }));
    await type("adobo");
    expect(screen.queryByRole("button", { name: /Find/ })).toBeNull();
  });

  it("a tapped suggestion becomes a row with flavour words and a remove control (AC-01-11)", async () => {
    const api = fakeApi();
    const { lastFavourites } = setup(api);
    await type("si");
    await click(screen.getByRole("button", { name: /^Sinigang\s?Philippines/ }));
    expect(api.addCatalog).toHaveBeenCalledWith("D1");
    const chosen = screen.getByRole("list", { name: "Your dishes" });
    expect(chosen.textContent).toContain("Dish D1");
    expect(within(chosen).getByText("Sour")).toBeTruthy();
    expect(lastFavourites()).toEqual([{ dishId: "D1" }]);
    expect((searchBox() as HTMLInputElement).value).toBe("");

    // The swipe action exists only while a row is swiped (its colour must not show at the group's corners).
    expect(chosen.querySelectorAll("[data-swipe-action]")).toHaveLength(0);

    await click(within(chosen).getByRole("button", { name: "Remove Dish D1" }));
    expect(lastFavourites()).toEqual([]);
  });

  it("Find this dish shows a pending row and keeps the search open; a found dish resolves it (AC-01-12)", async () => {
    let answer!: (a: LookupAnswer) => void;
    const api = fakeApi({ lookup: vi.fn(() => new Promise<LookupAnswer>((r) => (answer = r))) });
    const { lastFavourites } = setup(api);
    await type("Grandma soup");
    await click(screen.getByRole("button", { name: /Find “Grandma soup”/ }));
    expect(api.lookup).toHaveBeenCalledWith("Grandma soup", null);
    expect(screen.getByText("Looking it up…")).toBeTruthy();
    expect(searchBox()).not.toBeNull();

    await type("si");
    await click(screen.getByRole("button", { name: /Sisig/ }));
    expect(lastFavourites()).toEqual([{ dishId: "D3" }]);

    const id = "6f1c2a52-8a7b-4c35-9d0e-6d8a3a1b2c3d";
    await act(async () => {
      answer({ kind: "found", card: card({ customDishId: id }, "Grandma soup") });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.queryByText("Looking it up…")).toBeNull();
    // The pending row keeps its place: first.
    expect(lastFavourites()).toEqual([{ customDishId: id }, { dishId: "D3" }]);
    expect(api.cards).toHaveBeenCalledWith([{ customDishId: id }]);
  });

  it("several candidates show Which one? with a button each; tapping one resolves the row (AC-01-13)", async () => {
    const id = "6f1c2a52-8a7b-4c35-9d0e-6d8a3a1b2c3d";
    const lookup = vi
      .fn<FavouritesApi["lookup"]>()
      .mockResolvedValueOnce({
        kind: "choice",
        candidates: [
          { kind: "lookup", label: "Pancit canton", pick: { name: "Pancit canton", countryCode: "PH" } },
          { kind: "lookup", label: "Pancit bihon", pick: { name: "Pancit bihon", countryCode: "PH" } },
        ],
      })
      .mockResolvedValueOnce({ kind: "found", card: card({ customDishId: id }, "Pancit bihon") });
    const { lastFavourites } = setup(fakeApi({ lookup }));
    await type("pancit");
    await click(screen.getByRole("button", { name: /Find/ }));
    expect(screen.getByText("Which one?")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Pancit bihon" }));
    expect(lookup).toHaveBeenLastCalledWith("pancit", { name: "Pancit bihon", countryCode: "PH" });
    expect(screen.queryByText("Which one?")).toBeNull();
    expect(lastFavourites()).toEqual([{ customDishId: id }]);
  });

  it("a catalog match from the lookup resolves through the catalog", async () => {
    const api = fakeApi({
      lookup: vi.fn(async (): Promise<LookupAnswer> => ({ kind: "catalog", suggestions: [suggestion("D7", "Pho bo")] })),
    });
    const { lastFavourites } = setup(api);
    await type("pho");
    await click(screen.getByRole("button", { name: /Find/ }));
    expect(api.addCatalog).toHaveBeenCalledWith("D7");
    expect(lastFavourites()).toEqual([{ dishId: "D7" }]);
  });

  it("a failed lookup says so with Try again and Remove; it never blocks the step (AC-01-14)", async () => {
    const api = fakeApi();
    const { lastFavourites } = setup(api);
    await type("zzzz");
    await click(screen.getByRole("button", { name: /Find/ }));
    expect(screen.getByText("We couldn't find this dish")).toBeTruthy();
    expect(searchBox()).not.toBeNull();
    await click(screen.getByRole("button", { name: "Try again" }));
    expect(api.lookup).toHaveBeenCalledTimes(2);
    await click(screen.getByRole("button", { name: "Remove zzzz" }));
    expect(screen.queryByText("We couldn't find this dish")).toBeNull();
    expect(lastFavourites() ?? []).toEqual([]);
  });

  it("with 3 rows the search field hides; a 4th cannot be added (AC-01-15)", async () => {
    const { lastFavourites } = setup(fakeApi());
    for (const name of [/^Sinigang\s?Philippines/, /Sisig/, /Silog/]) {
      await type("si");
      await click(screen.getByRole("button", { name }));
    }
    expect(lastFavourites()).toEqual([{ dishId: "D1" }, { dishId: "D3" }, { dishId: "D4" }]);
    expect(searchBox()).toBeNull();
  });

  it("shows saved favourites again on resume and Back, without changing them", async () => {
    const api = fakeApi();
    const favourites = [{ dishId: "D1" }, { dishId: "D2" }];
    const { onChange } = setup(api, { ...DEFAULT_ANSWERS, favourites });
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(api.cards).toHaveBeenCalledWith(favourites);
    const chosen = screen.getByRole("list", { name: "Your dishes" });
    expect(chosen.textContent).toContain("Dish D1");
    expect(chosen.textContent).toContain("Dish D2");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("drops a saved favourite that no longer exists", async () => {
    const api = fakeApi({ cards: vi.fn(async () => [card({ dishId: "D1" }, "Dish D1"), null]) });
    const { lastFavourites } = setup(api, { ...DEFAULT_ANSWERS, favourites: [{ dishId: "D1" }, { dishId: "GONE" }] });
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(lastFavourites()).toEqual([{ dishId: "D1" }]);
  });

  it("a tap while a lookup answer is still being applied keeps both rows (no lost update)", async () => {
    let answer!: (a: LookupAnswer) => void;
    const id = "6f1c2a52-8a7b-4c35-9d0e-6d8a3a1b2c3d";
    const { lastFavourites } = setup(fakeApi({ lookup: vi.fn(() => new Promise<LookupAnswer>((r) => (answer = r))) }));
    await type("Grandma soup");
    await click(screen.getByRole("button", { name: /Find/ }));
    await type("si");
    const sisig = screen.getByRole("button", { name: /Sisig/ });
    await act(async () => {
      answer({ kind: "found", card: card({ customDishId: id }, "Grandma soup") });
      await Promise.resolve();
      await Promise.resolve();
      fireEvent.click(sisig);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.queryByText("Looking it up\u2026")).toBeNull();
    expect(lastFavourites()).toEqual([{ customDishId: id }, { dishId: "D3" }]);
  });

  it("a lookup that lands on a dish already chosen adds nothing and logs nothing more", async () => {
    const api = fakeApi({
      lookup: vi.fn(async (): Promise<LookupAnswer> => ({ kind: "catalog", suggestions: [suggestion("D3", "Sisig")] })),
    });
    const { lastFavourites } = setup(api);
    await type("si");
    await click(screen.getByRole("button", { name: /Sisig/ }));
    await type("sisig na baboy");
    await click(screen.getByRole("button", { name: /Find/ }));
    expect(api.addCatalog).toHaveBeenCalledTimes(1);
    expect(lastFavourites()).toEqual([{ dishId: "D3" }]);
    expect(screen.getAllByRole("listitem").length).toBe(1);
  });

  it("a second tap on a candidate does not start a second lookup", async () => {
    const lookup = vi
      .fn<FavouritesApi["lookup"]>()
      .mockResolvedValueOnce({
        kind: "choice",
        candidates: [{ kind: "lookup", label: "Pancit bihon", pick: { name: "Pancit bihon", countryCode: "PH" } }],
      })
      .mockImplementation(() => new Promise(() => {}));
    setup(fakeApi({ lookup }));
    await type("pancit");
    await click(screen.getByRole("button", { name: /Find/ }));
    const button = screen.getByRole("button", { name: "Pancit bihon" });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

