// @vitest-environment jsdom
/**
 * Issue #309: the Favourites screen pushed from My Taste (docs/features/05-my-taste.md AC-05-41, AC-05-42, AC-05-43;
 * DESIGN 6.9b; 01 AC-01-10 to AC-01-16). Copy as written in the ACs (coordinator default pending, 05 open question 8).
 * Written before the code (test writer, issue #309).
 *
 * Interface these tests expect from ./favourites-screen:
 *   <FavouritesScreen initial={MyFavouriteRow[]} save={SaveFavourite} api?={FavouritesApi} />  (own toasts)
 *     MyFavouriteRow = FavouriteCard & { position: number }   (src/features/my-taste/model.ts)
 *     SaveFavourite = (input:
 *         | { action: "add"; favourite: { dishId } | { customDishId } }
 *         | { action: "remove"; favourite }
 *         | { action: "undo"; favourite; position: number })
 *       => Promise<{ ok: true; favourites: { position: number; favourite }[] } | { ok: false; errorCode?: string }>
 *     api: the onboarding step-2 FavouritesApi (search, lookup, ...) from ../onboarding/favourites/api
 *   <FavouritesLoadError />  (no props; Try again = router.refresh())
 * Names: list "Your favourites"; "Edit" / "Done"; remove control "Remove {dish}"; search field "Search dishes";
 * suggestion list "Suggestions" (as onboarding step 2). Rows show in position order.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), back: vi.fn() }) }));

import type { FavouriteAnswer } from "../onboarding/flow/answers";
import type { FavouriteCard } from "../onboarding/favourites/card";
import type { FavouritesApi, LookupAnswer, Suggestion } from "../onboarding/favourites/api";
import { FavouritesLoadError, FavouritesScreen } from "./favourites-screen";

afterEach(() => {
  cleanup();
  refresh.mockReset();
});

const PH = { iso2: "PH", displayName: "Philippines", flag: "\u{1F1F5}\u{1F1ED}" };
const CUSTOM = "3a0f5f1e-7d55-4c1e-9b8e-000000000309";

type Row = FavouriteCard & { position: number };
const row = (position: number, favourite: FavouriteAnswer, name: string): Row => ({
  position,
  favourite,
  name,
  variantLabel: null,
  place: PH,
  tileHue: 10,
  words: [],
});
const SINIGANG = row(1, { dishId: "D1" }, "Sinigang");
const ADOBO = row(2, { dishId: "D2" }, "Adobo");
const SISIG = row(3, { dishId: "D3" }, "Sisig");

const suggestion = (dishId: string, name: string): Suggestion => ({ dishId, name, variantLabel: null, place: PH, tier: "partial" });
const SUGGESTIONS = [suggestion("D1", "Sinigang"), suggestion("D3", "Sisig"), suggestion("D4", "Silog")];

function fakeApi(over: Partial<FavouritesApi> = {}): FavouritesApi {
  return {
    search: vi.fn(async (q: string) => ({
      results: SUGGESTIONS.filter((s) => s.name.toLowerCase().startsWith(q.toLowerCase().slice(0, 2))),
      exact: false,
    })),
    lookup: vi.fn(async (): Promise<LookupAnswer> => ({ kind: "failed" })),
    addCatalog: vi.fn(async (dishId: string) => ({ ...row(0, { dishId }, `Dish ${dishId}`) })),
    cards: vi.fn(async (favs: readonly FavouriteAnswer[]) => favs.map((f) => row(0, f, "x"))),
    ...over,
  };
}

type Input =
  | { action: "add"; favourite: FavouriteAnswer }
  | { action: "remove"; favourite: FavouriteAnswer }
  | { action: "undo"; favourite: FavouriteAnswer; position: number };
type Slot = { position: number; favourite: FavouriteAnswer };
type Result = { ok: true; favourites: Slot[] } | { ok: false; errorCode?: string };
type Save = (input: Input) => Promise<Result>;

const key = (f: FavouriteAnswer) => ("dishId" in f ? f.dishId : f.customDishId);

/** A save that keeps its own copy of user_favourites and applies each single-row change as the server would. */
function okSave(initial: readonly Row[]) {
  let slots: Slot[] = initial.map((r) => ({ position: r.position, favourite: r.favourite }));
  return vi.fn<Save>(async (input) => {
    if (input.action === "remove") {
      slots = slots.filter((s) => key(s.favourite) !== key(input.favourite));
    } else {
      const position =
        input.action === "undo" ? input.position : [1, 2, 3].find((p) => !slots.some((s) => s.position === p))!;
      slots = [...slots, { position, favourite: input.favourite }].sort((a, b) => a.position - b.position);
    }
    return { ok: true, favourites: slots };
  });
}
const failSave = () => vi.fn<Save>(async () => ({ ok: false, errorCode: "save_failed" }));

async function renderScreen(initial: readonly Row[], save: ReturnType<typeof okSave> = okSave(initial), api = fakeApi()) {
  render(<FavouritesScreen initial={initial} save={save} api={api} />);
  await act(async () => {});
  return { save, api };
}

const favList = () => screen.queryByRole("list", { name: "Your favourites" });
const names = () =>
  favList()
    ? within(favList()!)
        .getAllByRole("listitem")
        .map((li) => ["Sinigang", "Adobo", "Sisig", "Silog", "Grandma soup"].find((n) => li.textContent?.includes(n)))
    : [];
const toastEl = () => document.querySelector("[data-toast]") as HTMLElement | null;
const toastText = () => toastEl()?.textContent ?? null;
const SAVED = "Saved. Your picks update on the next refresh.";
const ERROR = "Couldn't save. Try again.";

async function enterEdit() {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Edit" })));
}
async function remove(name: string) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: `Remove ${name}` })));
}
async function type(text: string) {
  await act(async () => {
    fireEvent.change(screen.getByRole("searchbox", { name: "Search dishes" }), { target: { value: text } });
  });
}
async function pickSuggestion(name: RegExp) {
  const list = await screen.findByRole("list", { name: "Suggestions" }, { timeout: 2000 });
  await act(async () => fireEvent.click(within(list).getByRole("button", { name })));
}

describe("Favourites screen layout (AC-05-41, DESIGN 6.9b)", () => {
  it("has the inline title 'Favourites', Back to My Taste and the favourites in position order", async () => {
    await renderScreen([SINIGANG, ADOBO, SISIG]);
    expect(screen.getByRole("heading", { level: 1, name: "Favourites" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Taste|Back/ }).getAttribute("href")).toBe("/my-taste");
    expect(names()).toEqual(["Sinigang", "Adobo", "Sisig"]);
    // The onboarding step-2 row content: name and "{flag} {place}".
    const first = within(favList()!).getAllByRole("listitem")[0];
    expect(first.textContent).toContain("Philippines");
    expect(first.textContent).toContain(PH.flag);
  });

  it("orders by position even when the stored positions have a gap or come unordered (AC-05-43)", async () => {
    await renderScreen([row(3, { dishId: "D3" }, "Sisig"), row(1, { dishId: "D1" }, "Sinigang")]);
    expect(names()).toEqual(["Sinigang", "Sisig"]);
  });

  it("with fewer than 3 favourites the onboarding search shows; with 3 it is hidden (AC-05-41, AC-01-15)", async () => {
    await renderScreen([SINIGANG, ADOBO]);
    expect(screen.getByRole("searchbox", { name: "Search dishes" })).toBeTruthy();
    cleanup();
    await renderScreen([SINIGANG, ADOBO, SISIG]);
    expect(screen.queryByRole("searchbox", { name: "Search dishes" })).toBeNull();
  });

  it("no favourites: 'No favourites' replaces the list, the search shows, and there is no Edit", async () => {
    await renderScreen([]);
    expect(screen.getByText("No favourites")).toBeTruthy();
    expect(favList()).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search dishes" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("Edit mode shows a 'Remove {dish}' control on every row; Done ends it", async () => {
    await renderScreen([SINIGANG, ADOBO]);
    expect(screen.queryByRole("button", { name: "Remove Sinigang" })).toBeNull();
    await enterEdit();
    expect(screen.getByRole("button", { name: "Remove Sinigang" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Adobo" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
    expect(screen.queryByRole("button", { name: "Remove Sinigang" })).toBeNull();
  });
});

describe("remove and Undo (AC-05-42)", () => {
  it("removes at once with no confirmation, one remove write, and the toast 'Removed {dish} from favourites.' with Undo", async () => {
    const { save } = await renderScreen([SINIGANG, ADOBO, SISIG]);
    await enterEdit();
    await remove("Adobo");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ action: "remove", favourite: { dishId: "D2" } });
    expect(names()).toEqual(["Sinigang", "Sisig"]);
    expect(toastText()).toContain("Removed Adobo from favourites.");
    expect(within(toastEl()!).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("Undo puts it back at its old position", async () => {
    const { save } = await renderScreen([SINIGANG, ADOBO, SISIG]);
    await enterEdit();
    await remove("Adobo");
    await act(async () => fireEvent.click(within(toastEl()!).getByRole("button", { name: "Undo" })));
    expect(save).toHaveBeenLastCalledWith({ action: "undo", favourite: { dishId: "D2" }, position: 2 });
    expect(names()).toEqual(["Sinigang", "Adobo", "Sisig"]);
  });

  it("removing the last favourite needs no confirmation either; the list becomes 'No favourites'", async () => {
    const { save } = await renderScreen([SINIGANG]);
    await enterEdit();
    await remove("Sinigang");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(save).toHaveBeenCalledWith({ action: "remove", favourite: { dishId: "D1" } });
    expect(screen.getByText("No favourites")).toBeTruthy();
  });

  it("removing one of 3 brings the search back (replace = Remove then add)", async () => {
    await renderScreen([SINIGANG, ADOBO, SISIG]);
    expect(screen.queryByRole("searchbox", { name: "Search dishes" })).toBeNull();
    await enterEdit();
    await remove("Sisig");
    expect(screen.getByRole("searchbox", { name: "Search dishes" })).toBeTruthy();
  });

  it("there is no separate replace control", async () => {
    await renderScreen([SINIGANG, ADOBO, SISIG]);
    await enterEdit();
    expect(screen.queryByRole("button", { name: /Replace/i })).toBeNull();
  });
});

describe("add (AC-05-41, AC-05-42)", () => {
  it("a tapped suggestion is added at the lowest free position, with one add write and the Saved toast", async () => {
    const { save } = await renderScreen([SINIGANG, SISIG]); // positions 1 and 3: a gap at 2
    await type("si");
    await pickSuggestion(/^Silog/);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ action: "add", favourite: { dishId: "D4" } });
    // Sinigang 1, Silog takes the free position 2, Sisig 3.
    expect(names()).toEqual(["Sinigang", "Silog", "Sisig"]);
    expect(toastText()).toContain(SAVED);
  });

  it("a dish already a favourite is never added twice", async () => {
    const { save } = await renderScreen([SINIGANG]);
    await type("si");
    const list = await screen.findByRole("list", { name: "Suggestions" }, { timeout: 2000 });
    const already = within(list).queryByRole("button", { name: /^Sinigang/ });
    if (already) await act(async () => fireEvent.click(already));
    expect(save).not.toHaveBeenCalledWith({ action: "add", favourite: { dishId: "D1" } });
    expect(names().filter((n) => n === "Sinigang")).toHaveLength(1);
  });

  it("a looked-up dish ('Find this dish') is added by its custom dish id", async () => {
    const found: LookupAnswer = {
      kind: "found",
      card: row(0, { customDishId: CUSTOM }, "Grandma soup"),
    };
    const api = fakeApi({
      search: vi.fn(async () => ({ results: [], exact: false })),
      lookup: vi.fn(async () => found),
    });
    const { save } = await renderScreen([SINIGANG], okSave([SINIGANG]), api);
    await type("grandma soup");
    const find = await screen.findByRole("button", { name: /Find/ }, { timeout: 2000 });
    await act(async () => fireEvent.click(find));
    await act(async () => {});
    expect(api.lookup).toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith({ action: "add", favourite: { customDishId: CUSTOM } });
    expect(names()).toEqual(["Sinigang", "Grandma soup"]);
  });

  it("search results are not filtered by the user's rules: the screen shows every suggestion the search returns (AC-01-16)", async () => {
    const api = fakeApi();
    await renderScreen([], okSave([]), api);
    await type("si");
    const list = await screen.findByRole("list", { name: "Suggestions" }, { timeout: 2000 });
    for (const s of SUGGESTIONS) expect(within(list).getByRole("button", { name: new RegExp(`^${s.name}`) })).toBeTruthy();
  });
});

describe("save failure (AC-05-42)", () => {
  it("a failed remove returns the list to its stored state and shows 'Couldn't save. Try again.' under it", async () => {
    const save = failSave();
    await renderScreen([SINIGANG, ADOBO], save as never);
    await enterEdit();
    await remove("Adobo");
    expect(names()).toEqual(["Sinigang", "Adobo"]);
    const error = screen.getByText(ERROR);
    expect(favList()!.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toastText() ?? "").not.toContain("Removed Adobo from favourites.");
  });

  it("a failed add returns the list to its stored state and shows the inline error", async () => {
    const save = failSave();
    await renderScreen([SINIGANG], save as never);
    await type("si");
    await pickSuggestion(/^Silog/);
    expect(names()).toEqual(["Sinigang"]);
    expect(screen.getByText(ERROR)).toBeTruthy();
    expect(toastText() ?? "").not.toContain(SAVED);
  });

  it("a save that throws is treated as a failure", async () => {
    const save = vi.fn<Save>(async () => {
      throw new Error("network");
    });
    await renderScreen([SINIGANG, ADOBO], save as never);
    await enterEdit();
    await remove("Sinigang");
    expect(names()).toEqual(["Sinigang", "Adobo"]);
    expect(screen.getByText(ERROR)).toBeTruthy();
  });
});

describe("Favourites screen load error (AC-05-43)", () => {
  it("shows \"Couldn't load your favourites.\" with Try again, which repeats the load", () => {
    render(<FavouritesLoadError />);
    expect(screen.getByText("Couldn't load your favourites.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Favourites" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------------------------------------------------ round 2
//
// review-design Mediums (DESIGN 6.9a / 6.9b focus rules; AC-05-42). The test writer's pick, following 6.9b ("after
// Undo, the restored row"; the 6.9a chain ends at the search field):
//   - an Undo whose save fails: the restored row is removed again, so focus moves to the search field (the list is
//     back to its stored state, below 3, so the search shows), never the page body;
//   - an add from the keyboard (a suggestion or "Find" row unmounts when the query clears; at 3 the whole search
//     hides): focus moves to the new row (as the restored row after Undo; its remove control in Edit mode).
// The tests focus the control first, as a keyboard user would, then activate it.

const focusedEl = () => document.activeElement;
const rowOf = (name: string) =>
  within(favList()!)
    .getAllByRole("listitem")
    .find((li) => li.textContent?.includes(name)) ?? null;
async function press(button: HTMLElement) {
  button.focus();
  await act(async () => fireEvent.click(button));
  await act(async () => {});
}

describe("Favourites screen focus (round 2, DESIGN 6.9a/6.9b)", () => {
  it("an Undo whose save fails: focus moves to the search field, not the page body", async () => {
    const save = vi.fn<Save>(async (input) =>
      input.action === "remove"
        ? { ok: true, favourites: [{ position: 1, favourite: SINIGANG.favourite }] }
        : { ok: false, errorCode: "save_failed" },
    );
    await renderScreen([SINIGANG, ADOBO], save);
    await enterEdit();
    await press(screen.getByRole("button", { name: "Remove Adobo" }));
    const undo = within(toastEl()!).getByRole("button", { name: "Undo" });
    await press(undo);
    expect(screen.getByText(ERROR)).toBeTruthy();
    expect(names()).toEqual(["Sinigang"]);
    expect(focusedEl(), "not the page body").not.toBe(document.body);
    expect(focusedEl()).toBe(screen.getByRole("searchbox", { name: "Search dishes" }));
  });

  it("adding a suggestion from the keyboard (below 3 after): focus moves to the new row", async () => {
    await renderScreen([SINIGANG]);
    await type("Si");
    const list = await screen.findByRole("list", { name: "Suggestions" }, { timeout: 2000 });
    await press(within(list).getByRole("button", { name: /Silog/ }));
    expect(names()).toEqual(["Sinigang", "Silog"]);
    expect(focusedEl(), "not the page body").not.toBe(document.body);
    expect(focusedEl()).toBe(rowOf("Silog"));
  });

  it("adding the 3rd favourite from the keyboard hides the search: focus moves to the new row", async () => {
    await renderScreen([SINIGANG, ADOBO]);
    await type("Si");
    const list = await screen.findByRole("list", { name: "Suggestions" }, { timeout: 2000 });
    await press(within(list).getByRole("button", { name: /Silog/ }));
    expect(screen.queryByRole("searchbox", { name: "Search dishes" }), "the search hides at 3").toBeNull();
    expect(focusedEl()).toBe(rowOf("Silog"));
  });
});
