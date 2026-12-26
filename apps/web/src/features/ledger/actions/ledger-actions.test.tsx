// @vitest-environment jsdom
/**
 * Issue 103 (AC-05-19 to AC-05-21; DESIGN 6.9 "List"; PRD rule 4): ledger row actions on the list screen, with fake
 * ledger and Eat this APIs. Loved: tap opens the dish detail, Cook opens the Recipe screen, Remove by swipe and in Edit
 * mode. Want to try: Eat this, Remove. Not for me: an always-visible Undo. Every action has a toast with Undo.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../../ui";
import { hideTabBadge } from "../../../lib/tab-badge";
import type { EatThisApi, EatThisResponse } from "../../eat-this/api";
import { recipeHref } from "../../recipe/api";
import type { SwipeDeckCard } from "../../swipe/stack/types";
import { LedgerListScreen } from "../lists/list-screen";
import type { LedgerList, LedgerRowView } from "../model";

import { MOVED_BACK, type LedgerActionsApi } from "./api";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.animate ??= function () {
    return { finished: Promise.resolve(), cancel: () => {} } as unknown as Animation;
  };
  // jsdom has no PointerEvent: a MouseEvent with a pointer id is enough for the swipe.
  if (!("PointerEvent" in window)) {
    class FakePointerEvent extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    (window as unknown as { PointerEvent: unknown }).PointerEvent = FakePointerEvent;
  }
});
afterEach(() => {
  cleanup();
  hideTabBadge("my-taste");
});

const card = (dishId: string, name: string): SwipeDeckCard => ({
  position: 1,
  dishId,
  action: null,
  card: {
    name,
    nativeName: null,
    description: "A main dish from Testland.",
    emoji: null,
    tileHue: 200,
    place: { name: "Testland", flag: null },
    tag: null,
    meta: null,
    reason: "",
    flavourRows: [],
  },
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

const row = (
  dishId: string,
  name: string,
  withCard: boolean,
  source: LedgerRowView["source"] = "swipe",
  crave = false,
): LedgerRowView => ({
  dishId,
  name,
  place: { name: "Testland", flag: null },
  tileHue: 10,
  at: "2026-12-04T10:00:00.000Z",
  source,
  crave,
  card: withCard ? card(dishId, name) : null,
});

/**
 * Issue #253 adds `setCrave(dishId, crave)` to LedgerActionsApi (POST /api/ledger/crave { dishId, crave }): the star
 * toggle on Liked moves the dish between Crave and Would order, replacing its answer (AC-05-19, AC-05-30, AC-12-08).
 */
function fakeApi(over: Partial<LedgerActionsApi> = {}) {
  const calls: unknown[][] = [];
  const api: LedgerActionsApi = {
    remove: vi.fn(async (list: LedgerList, dishId: string) => {
      calls.push(["remove", list, dishId]);
      return { signalIds: [`sig-${dishId}`] };
    }),
    restore: vi.fn(async (ids: readonly string[]) => {
      calls.push(["restore", [...ids]]);
    }),
    setCrave: vi.fn(async (dishId: string, crave: boolean) => {
      calls.push(["setCrave", dishId, crave]);
    }),
    ...over,
  };
  return { api, calls };
}

const STAMP: EatThisResponse = {
  mealLogId: "m-1",
  dishId: "W-1",
  newStamp: true,
  firstStamp: true,
  firstForPlace: true,
  place: null,
  levelUp: null,
};

function fakeEatApi() {
  const eaten: unknown[] = [];
  const api: EatThisApi = {
    eat: async (request) => {
      eaten.push(request);
      return STAMP;
    },
    undo: async () => {},
    todaysMeals: async () => [],
  };
  return { api, eaten };
}

async function show(list: LedgerList, rows: LedgerRowView[], api: LedgerActionsApi, eatApi?: EatThisApi) {
  render(
    <ToastProvider>
      <LedgerListScreen list={list} rows={rows} api={api} eatApi={eatApi ?? fakeEatApi().api} />
    </ToastProvider>,
  );
  await act(async () => {});
}

const names = () => screen.queryAllByRole("listitem").map((li) => li.querySelector("[data-part='name']")?.textContent);
const settle = () => act(async () => {});

describe("Loved rows (AC-05-19)", () => {
  it("opens the dish detail on tap, with Cook to the Recipe screen; the row also has Cook", async () => {
    await show("loved", [row("L-1", "Test ramen", true, "feedback")], fakeApi().api);

    const li = screen.getByRole("listitem");
    expect(within(li).getByRole("link", { name: "Cook Test ramen" }).getAttribute("href")).toBe(recipeHref("L-1"));
    fireEvent.click(within(li).getByRole("button", { name: /Test ramen/ }));
    const sheet = screen.getByRole("dialog", { name: "Test ramen" });
    expect(within(sheet).getByText("A main dish from Testland.")).toBeTruthy();
    expect(within(sheet).getByRole("link", { name: "Cook" }).getAttribute("href")).toBe(recipeHref("L-1"));
    expect(within(sheet).queryByRole("button", { name: "Eat this" })).toBeNull();
  });

  it("offers neither detail nor Cook for a dish that no longer fits the user's rules (no card)", async () => {
    await show("loved", [row("L-2", "Test pie", false, "feedback")], fakeApi().api);
    const li = screen.getByRole("listitem");
    expect(within(li).queryByRole("link")).toBeNull();
    // #253: the only control left is the star toggle (it changes the answer, never shows the dish as a pick).
    expect(within(li).queryAllByRole("button")).toHaveLength(1);
    expect(within(li).getByRole("button", { name: "Crave" })).toBeTruthy();
    expect(li.textContent).toContain("Test pie");
  });

  it("removes in Edit mode, with a toast whose Undo brings the row back in its place", async () => {
    const { api, calls } = fakeApi();
    await show("loved", [row("L-1", "Test ramen", true), row("L-2", "Test pie", false), row("L-3", "Test stew", true)], api);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("link", { name: /Cook/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Test pie" }));
    await settle();
    expect(names()).toEqual(["Test ramen", "Test stew"]);
    expect(screen.getByText("Removed from Liked.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(names()).toEqual(["Test ramen", "Test pie", "Test stew"]);
    expect(calls).toEqual([
      ["remove", "loved", "L-2"],
      ["restore", ["sig-L-2"]],
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getAllByRole("link", { name: /^Cook / })).toHaveLength(2);
  });

  it("removes by swipe: dragging the row left shows the Remove action", async () => {
    const { api, calls } = fakeApi();
    await show("loved", [row("L-1", "Test ramen", true)], api);
    const li = screen.getByRole("listitem");
    expect(li.querySelector("[data-swipe-action]")).toBeNull();

    const surface = li.firstElementChild as HTMLElement;
    fireEvent.pointerDown(surface, { clientX: 300, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 240, clientY: 12, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 200, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: 200, clientY: 12, pointerId: 1 });
    const action = li.querySelector<HTMLButtonElement>("[data-swipe-action]");
    expect(action?.textContent).toBe("Remove");
    fireEvent.click(action!);
    await settle();
    expect(calls).toEqual([["remove", "loved", "L-1"]]);
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("keeps the row and says so when Remove fails", async () => {
    const { api } = fakeApi({
      remove: async () => {
        throw new Error("offline");
      },
    });
    await show("loved", [row("L-1", "Test ramen", true)], api);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Test ramen" }));
    await settle();
    expect(names()).toEqual(["Test ramen"]);
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
  });

  it("shows the empty line once the last row is removed, and no Edit button", async () => {
    await show("loved", [row("L-1", "Test ramen", true)], fakeApi().api);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Test ramen" }));
    await settle();
    expect(screen.getByText("Dishes you crave or would order show up here.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(Edit|Done)$/ })).toBeNull();
  });
});

describe("Want to try rows (AC-05-20)", () => {
  it("Eat this logs the meal through the shared Eat this flow (source want_to_try) and shows the stamp", async () => {
    const eat = fakeEatApi();
    await show("want_to_try", [row("W-1", "Test ramen", true)], fakeApi().api, eat.api);

    const li = screen.getByRole("listitem");
    fireEvent.click(within(li).getByRole("button", { name: "Eat this" }));
    await settle();
    expect(eat.eaten).toEqual([expect.objectContaining({ dishId: "W-1", source: "want_to_try" })]);
    expect(screen.getByText(/^Stamped!/)).toBeTruthy();
    const done = within(li).getByRole("button", { name: "Eating this" });
    expect(done.getAttribute("aria-disabled")).toBe("true");
    // The Matcha done state with a check, at the row's small size (DESIGN 5.2, C15).
    expect(done.getAttribute("data-state")).toBe("done");
    expect(done.className).toContain("bg-matcha");
    expect(done.className).toContain("h-control");
    expect(done.querySelector("svg")).not.toBeNull();
  });

  it("marks the rows busy until today's meals are read, then shows a dish eaten today as Eating this (issue 212)", async () => {
    let answer!: (meals: { mealLogId: string; dishId: string }[]) => void;
    const eatApi: EatThisApi = {
      eat: vi.fn(async () => STAMP),
      undo: async () => {},
      todaysMeals: () => new Promise((resolve) => (answer = resolve)),
    };
    await show("want_to_try", [row("W-1", "Test ramen", true), row("W-3", "Test curry", true)], fakeApi().api, eatApi);
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("true");

    await act(async () => answer([{ mealLogId: "m-0", dishId: "W-1" }]));
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBeNull();
    const [ramen, curry] = screen.getAllByRole("listitem");
    expect(within(ramen).getByRole("button", { name: "Eating this" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(curry).getByRole("button", { name: "Eat this" })).toBeTruthy();
  });

  it("offers no Eat this for a dish that no longer fits the user's rules, but still Remove", async () => {
    const { api, calls } = fakeApi();
    await show("want_to_try", [row("W-2", "Test pie", false)], api);
    expect(screen.queryByRole("button", { name: "Eat this" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Test pie" }));
    await settle();
    expect(calls).toEqual([["remove", "want_to_try", "W-2"]]);
    expect(screen.getByText("Removed from Want to eat.")).toBeTruthy();
  });
});

describe("Liked star toggle (issue #253; AC-05-17, AC-05-19, AC-05-30; DESIGN 6.9 List)", () => {
  const liked = () => [
    row("C-1", "Test crave one", true, "feedback", true),
    row("L-1", "Test liked one", true, "swipe", false),
    row("L-2", "Test liked two", false, "swipe", false),
  ];

  it('each Liked row has a star button named "Crave", pressed for Crave and not for Would order', async () => {
    await show("loved", liked(), fakeApi().api);
    const [c1, l1, l2] = screen.getAllByRole("listitem");
    expect(within(c1).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(l1).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe("false");
    // The star works also on a row whose dish no longer fits the rules (it changes the answer, not the picks).
    expect(within(l2).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("tapping the star on a Would order row makes it Crave and moves it into the Crave part, above the Would order rows", async () => {
    const { api, calls } = fakeApi();
    await show("loved", liked(), api);
    const l2 = screen.getAllByRole("listitem")[2]!;
    fireEvent.click(within(l2).getByRole("button", { name: "Crave" }));
    await settle();
    expect(calls).toEqual([["setCrave", "L-2", true]]);
    expect(names().indexOf("Test liked two")).toBeLessThan(names().indexOf("Test liked one"));
    const moved = screen.getAllByRole("listitem").find((li) => li.textContent?.includes("Test liked two"))!;
    expect(within(moved).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("tapping a lit star makes the dish Would order and moves it below the Crave part", async () => {
    const { api, calls } = fakeApi();
    await show("loved", liked(), api);
    fireEvent.click(within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: "Crave" }));
    await settle();
    expect(calls).toEqual([["setCrave", "C-1", false]]);
    const moved = screen.getAllByRole("listitem").find((li) => li.textContent?.includes("Test crave one"))!;
    expect(within(moved).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("a failed toggle puts the star and the row back and says so", async () => {
    const { api } = fakeApi({
      setCrave: async () => {
        throw new Error("offline");
      },
    });
    await show("loved", liked(), api);
    fireEvent.click(within(screen.getAllByRole("listitem")[1]!).getByRole("button", { name: "Crave" }));
    await settle();
    expect(names()).toEqual(["Test crave one", "Test liked one", "Test liked two"]);
    expect(within(screen.getAllByRole("listitem")[1]!).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
  });

  it("Want to eat and Not for me rows have no star", async () => {
    await show("want_to_try", [row("W-1", "Test ramen", true)], fakeApi().api);
    expect(screen.queryByRole("button", { name: "Crave" })).toBeNull();
    cleanup();
    await show("not_for_me", [row("N-1", "Test pie", false, "today")], fakeApi().api);
    expect(screen.queryByRole("button", { name: "Crave" })).toBeNull();
  });
});

describe("Not for me rows (AC-05-21)", () => {
  it("has an always-visible Undo that moves the dish back, with the exact toast and its own Undo", async () => {
    const { api, calls } = fakeApi();
    await show("not_for_me", [row("N-1", "Test ramen", false, "today"), row("N-2", "Test pie", false, "today")], api);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();

    const undo = within(screen.getAllByRole("listitem")[1]).getByRole("button", { name: /^Undo/ });
    expect(undo.textContent).toBe("Undo");
    fireEvent.click(undo);
    await settle();
    expect(names()).toEqual(["Test ramen"]);
    expect(screen.getByText(MOVED_BACK)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(names()).toEqual(["Test ramen", "Test pie"]);
    expect(calls).toEqual([
      ["remove", "not_for_me", "N-2"],
      ["restore", ["sig-N-2"]],
    ]);
  });

  it("keeps the row removed and says so when the toast's Undo fails", async () => {
    const { api } = fakeApi({
      restore: async () => {
        throw new Error("offline");
      },
    });
    await show("not_for_me", [row("N-1", "Test ramen", false, "today")], api);
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.getByText("Couldn't undo. Try again.")).toBeTruthy();
  });
});

/**
 * AC-05-17 (revised 2026-12-26, coordinator default): an onboarding favourite on Liked is display only. Its row
 * (`LedgerRowView.favourite: true`) has no star, shows a caption-1 secondary "Favourite" caption in place of the date,
 * and has no Remove action: no path removes a starting dish outside onboarding today (see
 * .agent-handoff/253/tests.md; if the implementer finds one, Remove must do what that path does and this test changes).
 */
describe("onboarding favourite rows on Liked (AC-05-17 revised 2026-12-26)", () => {
  const favourite = (withCard: boolean) => ({ ...row("F-1", "Test dumpling", withCard, "my_taste"), favourite: true });

  it('shows "Favourite" in place of the date and no star', async () => {
    await show("loved", [row("L-1", "Test ramen", true, "my_taste"), favourite(true)], fakeApi().api);
    const [answered, fav] = screen.getAllByRole("listitem");
    expect(within(answered!).queryByText("Favourite")).toBeNull();
    expect(answered!.querySelector("time")).not.toBeNull();
    expect(within(fav!).getByText("Favourite")).toBeTruthy();
    expect(fav!.querySelector("time")).toBeNull();
    expect(fav!.textContent).toContain("Testland · Favourite");
    expect(within(fav!).queryByRole("button", { name: "Crave" })).toBeNull();
  });

  it("has no Remove action, in Edit mode or by swipe, and calls no list API", async () => {
    const { api, calls } = fakeApi();
    await show("loved", [row("L-1", "Test ramen", true), favourite(true)], api);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("button", { name: "Remove Test ramen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Test dumpling" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    const fav = screen.getAllByRole("listitem")[1]!;
    const surface = fav.firstElementChild as HTMLElement;
    fireEvent.pointerDown(surface, { clientX: 300, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 240, clientY: 12, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 200, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: 200, clientY: 12, pointerId: 1 });
    expect(fav.querySelector("[data-swipe-action]")).toBeNull();
    await settle();
    expect(calls).toEqual([]);
  });

  it("a favourite that no longer fits the user's rules (no card) offers no detail and no Cook", async () => {
    await show("loved", [favourite(false)], fakeApi().api);
    const li = screen.getByRole("listitem");
    expect(within(li).queryByRole("link")).toBeNull();
    expect(within(li).queryAllByRole("button")).toHaveLength(0);
    expect(within(li).getByText("Favourite")).toBeTruthy();
  });
});

/**
 * Round 4 (AC-05-17, updated f6e6469; PRD rule 4): Remove on a Liked row whose dish is also an onboarding favourite
 * withdraws the answer; the row turns into its Favourite row (no star, "Favourite" caption, no Remove) with the toast
 * "Answer removed. Still a favourite." and Undo, which restores the answer and its star.
 */
describe("Remove on an answered favourite (round 4, AC-05-17)", () => {
  it('turns the row into its Favourite row with "Answer removed. Still a favourite."; Undo restores the star', async () => {
    const { api, calls } = fakeApi({
      remove: vi.fn(async (list: LedgerList, dishId: string) => {
        calls.push(["remove", list, dishId]);
        return { signalIds: [`sig-${dishId}`], stillFavourite: true };
      }),
    });
    await show("loved", [row("F-1", "Test dumpling", true, "feedback", true), row("L-1", "Test ramen", true)], api);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Test dumpling" }));
    await settle();
    expect(screen.getByText("Answer removed. Still a favourite.")).toBeTruthy();
    expect(screen.queryByText("Removed from Liked.")).toBeNull();
    // Still listed, now as the Favourite row: no Remove, no star, the caption in place of the date.
    expect(names()).toContain("Test dumpling");
    expect(screen.queryByRole("button", { name: "Remove Test dumpling" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const fav = screen.getAllByRole("listitem").find((li) => li.textContent?.includes("Test dumpling"))!;
    expect(within(fav).getByText("Favourite")).toBeTruthy();
    expect(within(fav).queryByRole("button", { name: "Crave" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(calls).toEqual([
      ["remove", "loved", "F-1"],
      ["restore", ["sig-F-1"]],
    ]);
    const back = screen.getAllByRole("listitem").find((li) => li.textContent?.includes("Test dumpling"))!;
    expect(within(back).getByRole("button", { name: "Crave" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(back).queryByText("Favourite")).toBeNull();
  });
});
