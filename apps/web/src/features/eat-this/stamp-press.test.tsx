// @vitest-environment jsdom
/**
 * Issue #230: the stamp press and Share on the level-up toast. Written before the code (test writer, issue #230).
 * - 06 AC-06-18, DESIGN 5.14 / 7 motion 11 `stamp-press`: the small stamp mark on the Today card's "Stamped · {place}"
 *   line plays one press, once, only when the saved Eat this is the first stamp from a place never stamped before
 *   (`firstForPlace`) or raises the level (`levelUp`); no other Eat this plays it, nor a dish eaten earlier today. The
 *   press is marked `data-motion="stamp-press"` on the stamp mark (the hook the e2e test e2e/stamp-press.spec.ts
 *   shares; timing, `--duration-press` and the Reduce Motion fallback are checked there).
 * - 06 AC-06-15, 05 AC-05-04, AC-09-10, DESIGN 5.11: the toast "You're now a {level}." has a "Share" button. Share
 *   opens the share sheet with the identity-card text and nothing else, or copies it and shows "Copied" where the
 *   share sheet is missing. The text comes with the eat answer as `levelUp.shareText` (server test:
 *   src/server/passport/eat-this.test.ts).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TodayPickView } from "../../server/today/picks";
import { TOAST_DURATION_MS, ToastProvider } from "../../ui";
import { hideTabBadge } from "../../lib/tab-badge";
import { IDENTITY_SHARE_TITLE } from "../my-taste/share";
import type { TodayPlace } from "../today/card-model";
import { TodayCard } from "../today/TodayCard";

import type { EatThisApi, EatThisResponse } from "./api";
import { EatThisProvider } from "./eat-this-state";

const PLACES: readonly TodayPlace[] = [{ iso2: "JP", displayName: "Testland Override", flag: "\u{1F1EF}\u{1F1F5}" }];
const MEAL_ID = "00000000-0000-4000-b000-000000000230";
const DISH_ID = "EA-T-230/ref";
const SHARE_TEXT = "My taste: Hot & sour broth. Level 2 \u00b7 Taster on Flavor Hunter.";

const pick: TodayPickView = {
  slot: 1,
  segment: "cook",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: DISH_ID,
    name: "Press Noodles",
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
};

type Facts = { firstStamp?: boolean; firstForPlace?: boolean; newStamp?: boolean; levelUp?: boolean };

function answer({ firstStamp = false, firstForPlace = false, newStamp = true, levelUp = false }: Facts): EatThisResponse {
  return {
    mealLogId: MEAL_ID,
    dishId: DISH_ID,
    newStamp,
    firstStamp,
    firstForPlace,
    place: { iso2: "JP", displayName: "Testland Override", flag: "\u{1F1EF}\u{1F1F5}" },
    levelUp: levelUp ? ({ level: 2, name: "Taster", shareText: SHARE_TEXT } as EatThisResponse["levelUp"]) : null,
  };
}

function apiAnswering(facts: Facts, eatenToday = false): EatThisApi {
  return {
    eat: async () => answer(facts),
    undo: async () => {},
    todaysMeals: async () => (eatenToday ? [{ dishId: DISH_ID, mealLogId: MEAL_ID }] : []),
  };
}

beforeEach(() => {
  // Why this (issue #83) asks POST /api/reasons; nothing leaves the test.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ reasons: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  hideTabBadge("my-taste");
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
});

async function renderCard(api: EatThisApi) {
  render(
    <ToastProvider>
      <EatThisProvider api={api}>
        <TodayCard pick={pick} places={PLACES} />
      </EatThisProvider>
    </ToastProvider>,
  );
  await act(async () => {});
  return screen.getByRole("article");
}

async function eat(card: HTMLElement) {
  await act(async () => void fireEvent.click(within(card).getByRole("button", { name: "Eat this" })));
}

const presses = (root: ParentNode = document) => root.querySelectorAll('[data-motion="stamp-press"]');

describe("stamp press on the Stamped line (AC-06-18)", () => {
  it.each([
    ["the first stamp from a new place", { firstForPlace: true }],
    ["the user's first stamp ever (also a new place)", { firstStamp: true, firstForPlace: true }],
    ["a level-up", { levelUp: true }],
    ["a new place that also levels up", { firstForPlace: true, levelUp: true }],
  ] as const)("%s: the stamp mark plays one press", async (_what, facts) => {
    const card = await renderCard(apiAnswering(facts));
    await eat(card);
    const marks = presses(card);
    expect(marks, "no `stamp-press` mark after a saved Eat this that should press").toHaveLength(1);
    const mark = marks[0];
    // On the stamp mark of the Stamped line: decorative (aria-hidden), the accent-ringed circle before "Stamped".
    expect(mark.closest('[aria-hidden="true"]')).toBeTruthy();
    let line: Element | null = mark;
    while (line && line !== card && !/Stamped/.test(line.textContent ?? "")) line = line.parentElement;
    expect(line && line !== card, "the press is not inside the Stamped line").toBeTruthy();
    // Not on the Eat this button (that is the `confirm` check, motion 9).
    expect(mark.closest("button")).toBeNull();
    // Nothing else on the screen presses.
    expect(presses()).toHaveLength(1);
  });

  it.each([
    ["an ordinary new stamp from a place already stamped", { newStamp: true }],
    ["a repeat meal of a stamped dish", { newStamp: false }],
  ] as const)("%s: no press", async (_what, facts) => {
    const card = await renderCard(apiAnswering(facts));
    await eat(card);
    expect(within(card).getByRole("button", { name: "Eating this" }).getAttribute("data-state")).toBe("done");
    expect(presses()).toHaveLength(0);
  });

  it("a dish eaten earlier today (read back on load) shows the line still, with no press", async () => {
    await renderCard(apiAnswering({ firstForPlace: true }, true));
    expect(presses()).toHaveLength(0);
  });

  it("plays once: Undo then eating again with an ordinary answer plays no second press", async () => {
    let n = 0;
    const api: EatThisApi = {
      eat: async () => answer(n++ === 0 ? { firstForPlace: true } : {}),
      undo: async () => {},
      todaysMeals: async () => [],
    };
    const card = await renderCard(api);
    await eat(card);
    expect(presses()).toHaveLength(1);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    await eat(card);
    expect(presses()).toHaveLength(0);
  });
});

describe("Share on the level-up toast (AC-06-15, AC-05-04)", () => {
  async function levelToast() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = await renderCard(apiAnswering({ firstForPlace: true, levelUp: true }));
    await eat(card);
    // One toast at a time: the level toast waits until the stamp toast closes.
    expect(screen.queryByText("You're now a Taster.")).toBeNull();
    act(() => void vi.advanceTimersByTime(TOAST_DURATION_MS));
    const toast = document.querySelector("[data-toast]") as HTMLElement;
    expect(toast.textContent).toContain("You're now a Taster.");
    return toast;
  }

  it("the level toast has a Share button; the stamp toast has none", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = await renderCard(apiAnswering({ firstForPlace: true, levelUp: true }));
    await eat(card);
    const stampToast = document.querySelector("[data-toast]") as HTMLElement;
    expect(within(stampToast).queryByRole("button", { name: "Share" })).toBeNull();
    act(() => void vi.advanceTimersByTime(TOAST_DURATION_MS));
    const toast = document.querySelector("[data-toast]") as HTMLElement;
    expect(within(toast).getByRole("button", { name: "Share" })).toBeTruthy();
  });

  it("Share opens the share sheet with exactly the identity-card text and title, nothing else", async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const toast = await levelToast();
    await act(async () => void fireEvent.click(within(toast).getByRole("button", { name: "Share" })));
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0]).toEqual({ title: IDENTITY_SHARE_TITLE, text: SHARE_TEXT });
    expect(Object.keys(share.mock.calls[0][0]).sort()).toEqual(["text", "title"]);
  });

  it("no share sheet: copies the text and shows 'Copied'", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const toast = await levelToast();
    await act(async () => void fireEvent.click(within(toast).getByRole("button", { name: "Share" })));
    expect(writeText).toHaveBeenCalledWith(SHARE_TEXT);
    // "Copied" shows next (at once when Share closes the level toast, else after it).
    const seen = () => document.querySelector("[data-toast]")?.textContent ?? "";
    if (!seen().includes("Copied")) act(() => void vi.advanceTimersByTime(TOAST_DURATION_MS));
    expect(seen()).toContain("Copied");
  });
});
